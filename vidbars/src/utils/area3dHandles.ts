// area3dHandles.ts — the manipulator on a selected model in a 3D area's
// scene (three/tiltScene makeManip; Brian 2026-11-09: like Maya's). W
// move, E rotate, R scale (store/manipStore), on the world's axes or the
// model's own. Move: an arrow along its axis (up lifts it), the middle
// square on the camera's plane or, after a Ctrl-click on an arrow, on the
// plane across that axis. Rotate: a ring about its axis, held by its grab
// zones (the lit arcs), the outer ring on the camera's plane; + and - size
// the handles. Scale: an axis box stretches, the middle sizes. All kept with the scene
// (tiltStore placeOf, poseOf, sizeOf) and undoable. Installed once when
// this module loads, so a press on a handle reaches nothing else (as
// utils/notesTool).
//
// The same handles sit on a curve's selected points, or with none
// selected on the whole selected curve (Brian 2026-11-12: "We can use the
// manipulator controls from the models"), at their middle, on the world's
// axes: Move carries them (the up arrow lifts), Rotate turns them about
// their middle, Scale spreads them from it or draws them in. One point
// alone turns and sizes its tangent handles (utils/pathEdit).
//
// A selected 3D model on its own card or tile, in no 3D set, has a few of
// the same handles (Brian 2026-12-08: "any model I grab onto, if I'm in a
// WER move-rotate-scale mode, I should be able to scale it ... those would
// all be like default offsets"). Move: the up arrow alone, how high it
// floats over its card (floatOf, as its lift handle). Scale: the middle
// box alone, its size on its card (what a drag on the 3D model itself
// writes: sizeOf, or its card's Emphasis or Height). Rotate: the rings, a
// turn kept with the 3D model's file beside its squaring up
// (three/modelQuarter `free`), so it shows wherever that file does, the
// flat pictures of it too.

import { isTilted, useTiltStore, useModelScaleStore, type ScenePlace } from '../store/tiltStore'
import { useUndoCoordinator } from '../store/undoCoordinator'
import { useCanvasStore } from '../store/canvasStore'
import { models, cardModel } from '../components/Canvas/tilt/TiltModels'
import { useFreeNodeStore } from '../store/freeNodeStore'
import { useBoardsStore } from '../store/boardsStore'
import { PATH_KEY, type ManipHit } from '../three/tiltScene'
import { useNotesUi } from '../store/notesStore'
import { holdPoints, moveHeld, turnHeld, sizeHeld, type PointsHeld } from './pathEdit'
import { placeNow, dataKey, sceneOf, standsIn } from './area3dScene'
import { handlesLive, flatLiveSelected } from './liveTop'
import { useManip, MANIP_SIZE_STEP, MANIP_SIZE_MIN, MANIP_SIZE_MAX } from '../store/manipStore'
import { standOf, dockedHeight, setCardEmphasis, setCardHeight } from './stickDock'
import { useWorldScale } from './worldScale'
import { freeTurn, stretchBy, without, quarterable, quarterStamp, turnPreview, stretchPreview } from '../three/modelQuarter'

type Q = [number, number, number, number]
const mul = (a: Q, b: Q): Q => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
]

/** A model as a handle drag found it: where its settings are kept, and
 *  what they were. */
type Held = { dk: string; q0: Q; k0: number; s0: [number, number, number]; p0: ScenePlace }
/** A model on its own card, as a handle drag found it: how high it
 *  floats, its file, and what its size is and how that is written (none:
 *  held as it is, as with True size on). */
type Own = { h0: number; lift: Lifted[]; url: string | null; size: { k0: number; write: (k: number) => void; plain?: boolean } | null; turned: Q | null; stretched: [number, number, number] | null }
let drag: (ManipHit & Held & { x0: number; y0: number; a0: number; zoom: number; path?: PointsHeld; with: Held[]; mine?: Own }) | null = null

/** What sizes the 3D model of card or tile `key` on its own card, and
 *  how big it is now: as a drag on the 3D model itself there
 *  (components/Canvas/tilt/TiltedView). By the world scale, its card's
 *  Emphasis (held with True size on); docked to a measuring stick, its
 *  card's Height; else its size on its card. */
function ownSize(key: string, dk: string): Own['size'] {
  if (dk.startsWith('card:')) {
    const id = dk.slice(5), st = standOf(id, key.slice(5))
    const card = () => useBoardsStore.getState().groups.find(x => x.id === id)
    if (st.by === 'world') {
      return useWorldScale.getState().trueSize ? null : { k0: st.emph, write: k => { const c = card(); if (c) setCardEmphasis(c, k) } }
    }
    const ft0 = st.by === 'stick' ? dockedHeight(id) ?? dockedHeight(key.slice(5)) : null
    if (ft0) return { k0: 1, write: k => { const c = card(); if (c) setCardHeight(c, ft0 * k) } }
  }
  return {
    k0: useModelScaleStore.getState().sizeOf[dk] ?? 1,
    plain: true,
    write: k => {
      const ms = useModelScaleStore.getState()
      // Placed in a set that still goes by this size: the set keeps it.
      if (ms.setSizeOf[dk] === undefined && ms.placeOf[dk] && ms.sizeOf[dk] !== undefined) ms.setSetSize(dk, ms.sizeOf[dk])
      ms.setSize(dk, k)
    },
  }
}

/** The other selected models standing in a 3D set, as they are now: what
 *  is done to the one with the handles is done to each (Brian 2026-11-13:
 *  "A bunch of objects selected in the 3D set should be moved together if
 *  I'm performing any kind of operation on them"). Each is moved as far,
 *  and turned and sized about its own middle, as in Maya. Not one still
 *  waiting on its card (never placed in the set). */
function heldWith(key: string): Held[] {
  const fs = useFreeNodeStore.getState(), bs = useBoardsStore.getState(), ms = useModelScaleStore.getState()
  const keys = [
    ...fs.selectedIds.filter(id => fs.nodes[id]?.type === 'model' && !fs.nodes[id].pin).map(id => `node:${id}`),
    ...bs.selectedGroupIds.filter(id => !!cardModel(id)).map(id => `card:${id}`),
  ]
  const mine = dataKey(key)
  const out: Held[] = []
  for (const k of keys) {
    const dk = dataKey(k)
    if (dk === mine || out.some(h => h.dk === dk) || !ms.placeOf[dk] || !sceneOf(k)) continue
    out.push({
      dk, q0: (ms.poseOf[dk] as Q | undefined) ?? [0, 0, 0, 1], k0: ms.setSizeOf[dk] ?? ms.sizeOf[dk] ?? 1,
      s0: ms.stretchOf[dk] ?? [1, 1, 1], p0: ms.placeOf[dk],
    })
  }
  return out
}
/** A 3D model on its own card lifted along with the one in hand: where
 *  its float is kept, and what it was. */
export type Lifted = { key: string; dk: string; h0: number }
/** The other selected 3D models on their own cards or tiles, when the one
 *  in hand (`key`) is selected too: lifting it lifts each as far (Brian
 *  2026-12-09: "If I'm adjusting one, they're all moving. Because I've got
 *  them all selected"). Not one standing in a 3D set (that has its own
 *  handles), and none when the one in hand is not of the selection. */
export function liftedWith(key: string): Lifted[] {
  const fs = useFreeNodeStore.getState(), bs = useBoardsStore.getState(), ms = useModelScaleStore.getState()
  const keys = [
    ...fs.selectedIds.filter(id => fs.nodes[id]?.type === 'model' && !fs.nodes[id].pin).map(id => `node:${id}`),
    ...bs.selectedGroupIds.filter(id => !!cardModel(id)).map(id => `card:${id}`),
  ]
  const mine = dataKey(key)
  if (!keys.some(k => k === key || dataKey(k) === mine)) return []
  const out: Lifted[] = []
  for (const k of keys) {
    const dk = dataKey(k)
    if (dk === mine || out.some(h => h.dk === dk) || standsIn(k)) continue
    out.push({ key: k, dk, h0: ms.floatOf[dk] ?? 0 })
  }
  return out
}
/** The selected 3D models' rotation, or their scale, back as it came
 *  (Brian 2026-12-08: "There also needs to be a way to reset the scale.
 *  Because you could get some weird non-uniform places"; "Same for
 *  rotations"): the tags' reset buttons beside Rotate E and Scale R. In a
 *  3D set, its turn there, or its stretch and size there (back to its
 *  card's). On its own card, the turn or the stretch kept with its file
 *  (the bottom buttons' quarter turns stay: they have "As it came"), and
 *  with the stretch its size on its card. One step back undoes it. */
export function resetSelected(what: 'rotate' | 'scale') {
  const fs = useFreeNodeStore.getState(), bs = useBoardsStore.getState()
  const keys = [
    ...fs.selectedIds.filter(id => fs.nodes[id]?.type === 'model').map(id => `node:${id}`),
    ...bs.selectedGroupIds.filter(id => !!cardModel(id)).map(id => `card:${id}`),
  ]
  let stepped = false
  const step = () => { if (!stepped) { stepped = true; useUndoCoordinator.getState().checkpoint() } }
  const done = new Set<string>()
  for (const key of keys) {
    const dk = dataKey(key)
    if (done.has(dk)) continue
    done.add(dk)
    const ms = useModelScaleStore.getState()
    if (standsIn(key)) {
      if (what === 'rotate') { if (ms.poseOf[dk]) { step(); ms.setPose(dk, null) } }
      else if (ms.stretchOf[dk] || ms.setSizeOf[dk] !== undefined) {
        step()
        ms.setStretch(dk, null)
        const setSizeOf = { ...useModelScaleStore.getState().setSizeOf }
        delete setSizeOf[dk]
        useModelScaleStore.setState({ setSizeOf })
      }
      continue
    }
    const url = models.info?.(key)?.url ?? (key.startsWith('card:') ? cardModel(key.slice(5))?.url : null) ?? null
    const qt = quarterable(url) ? ms.quarterOf[url] : undefined
    if (what === 'rotate') {
      if (url && qt?.free) { step(); ms.setQuarter(url, without(qt, 'free')) }
      continue
    }
    if (url && qt?.stretch) { step(); ms.setQuarter(url, without(qt, 'stretch')) }
    const size = ownSize(key, dk)
    if (size?.plain && Math.abs(size.k0 - 1) > 1e-4) { step(); size.write(1) }
  }
}

let hover: string | null = null
/** The click that ends a handle drag selects nothing. */
let eatClick = false
/** The release of a Ctrl-click on a handle reaches nothing either. */
let eatUp = false

function setCursor(c: string | null) {
  document.documentElement.style.cursor = c ?? ''
}
const cursorOf = (h: ManipHit) => h.part === 'f' ? 'crosshair' : h.part === 's' || h.part[0] === 's' ? 'nwse-resize' : h.part[0] === 'r' ? 'grab' : 'move'

function hit(e: PointerEvent) {
  if (!models.gizmoAt || !handlesLive()) return null
  // With the Pen, the Pin or the Eraser in the hand a press is that tool's:
  // a selected model is drawn on where its handles are too.
  const tool = useNotesUi.getState().tool
  if (tool === 'pen' || tool === 'pin' || tool === 'erase') return null
  return models.gizmoAt(e.clientX, e.clientY)
}

function onDown(e: PointerEvent) {
  if (!e.isTrusted || e.button !== 0 || e.altKey) return
  const t = e.target as Element | null
  if (t?.closest?.('[data-notes-panel],[data-top-icon-bar],[data-tilt-hud]')) return
  const g = hit(e)
  if (!g) return
  e.preventDefault(); e.stopImmediatePropagation()
  // Ctrl-click an arrow: the middle square moves on the plane across it.
  // Ctrl-click the square: back on the camera's plane.
  if (e.ctrlKey || e.metaKey) {
    if (g.part === 'mx' || g.part === 'my' || g.part === 'mz') useManip.getState().set({ plane: g.part[1] as 'x' | 'y' | 'z' })
    else if (g.part === 'mc') useManip.getState().set({ plane: 'cam' })
    eatUp = true
    return
  }
  if (g.key === PATH_KEY) {
    // A curve's points: held as they are now, changed from that as it drags.
    const held = holdPoints()
    if (!held) { eatUp = true; return }
    useUndoCoordinator.getState().checkpoint()
    drag = {
      ...g, dk: '', x0: e.clientX, y0: e.clientY, a0: Math.atan2(e.clientY - g.c.y, e.clientX - g.c.x),
      q0: [0, 0, 0, 1], k0: 1, s0: [1, 1, 1], p0: { dx: 0, dy: 0, h: 0 }, zoom: useCanvasStore.getState().zoom, path: held, with: [],
    }
    models.manipHot?.(g.key, g.part)
    setCursor(g.part[0] === 'r' ? 'grabbing' : cursorOf(g))
    return
  }
  const ms = useModelScaleStore.getState()
  const dk = dataKey(g.key)
  // Waiting on its card, not yet in the set: it can only be moved (onto it).
  if (!ms.placeOf[dk] && sceneOf(g.key)?.docked && g.part[0] !== 'm') { eatUp = true; return }
  useUndoCoordinator.getState().checkpoint()
  // On its own card, in no 3D set: its own few handles.
  const mine: Own | undefined = !g.own ? undefined
    : { h0: ms.floatOf[dk] ?? 0, lift: g.part === 'my' ? liftedWith(g.key) : [], url: models.info?.(g.key)?.url ?? null, size: g.part[0] === 's' ? ownSize(g.key, dk) : null, turned: null, stretched: null }
  drag = {
    ...g, dk, x0: e.clientX, y0: e.clientY, a0: Math.atan2(e.clientY - g.c.y, e.clientX - g.c.x),
    q0: (ms.poseOf[dk] as Q | undefined) ?? [0, 0, 0, 1], k0: ms.setSizeOf[dk] ?? ms.sizeOf[dk] ?? 1,
    s0: ms.stretchOf[dk] ?? [1, 1, 1],
    p0: placeNow(g.key) ?? { dx: 0, dy: 0, h: 0 }, zoom: useCanvasStore.getState().zoom,
    // (A camera's focal point is its own.)
    with: g.part === 'f' || mine ? [] : heldWith(g.key),
    mine,
  }
  models.manipHot?.(g.key, g.part)
  setCursor(g.part[0] === 'r' ? 'grabbing' : cursorOf(g))
}

/** How far a move handle dragged (mx, my) screen px carries what it
 *  holds, in scene axes (canvas units): along one axis, or on a plane,
 *  (mx, my) = a·dir1 + b·dir2. */
function moveVec(d: ManipHit, mx: number, my: number, k: number): number[] | null {
  const ax = d.axes ?? []
  let co: number[] = []
  if (ax.length === 1) {
    const A = ax[0].dir, l2 = A.x * A.x + A.y * A.y
    co = [l2 > 1e-9 ? (mx * A.x + my * A.y) / l2 : 0]
  } else if (ax.length === 2) {
    const A = ax[0].dir, B = ax[1].dir
    const det = A.x * B.y - A.y * B.x
    if (Math.abs(det) < 1e-6) return null
    co = [(mx * B.y - my * B.x) / det, (A.x * my - A.y * mx) / det]
  }
  const v = [0, 0, 0]
  ax.forEach((a, i) => { for (let j = 0; j < 3; j++) v[j] += a.v[j] * co[i] * k })
  return v
}

/** How far a rotate handle has turned what it holds (radians, about its
 *  axis). A ring held by a grab zone turns with the drag along the ring
 *  where it was taken, one radian per ring radius, so it is as steady
 *  seen edge on as face on (Brian 2026-11-12: "very sensitive at a
 *  shallow angle"); the outer ring turns about the middle. Shift: in 15°
 *  steps. */
function turnOf(d: NonNullable<typeof drag>, e: PointerEvent): number {
  let th: number
  if (d.tan && d.rpx) th = ((e.clientX - d.x0) * d.tan.x + (e.clientY - d.y0) * d.tan.y) / d.rpx
  else th = Math.atan2(e.clientY - d.c.y, e.clientX - d.c.x) - d.a0
  if (e.shiftKey) th = Math.round(th / (Math.PI / 12)) * (Math.PI / 12)
  return d.tan && d.rpx ? th : th * (d.sign ?? 1)
}

function onMove(e: PointerEvent) {
  if (!drag) {
    // Over a handle: light it, and say so with the cursor.
    const g = e.buttons ? null : hit(e)
    const k = g ? `${g.key}|${g.part}` : null
    if (k !== hover) {
      hover = k
      models.manipHot?.(g?.key ?? null, g?.part ?? null)
      setCursor(g ? cursorOf(g) : null)
    }
    return
  }
  e.preventDefault(); e.stopImmediatePropagation()
  const d = drag
  const ms = useModelScaleStore.getState()
  const mx = e.clientX - d.x0, my = e.clientY - d.y0
  // Ground px → canvas units.
  const k = 1 / (d.zoom || 1)
  const p = d.part
  if (d.path) {
    // Scene axes (x across, y up, z down the canvas) → the canvas's own
    // (x across, y down it, z up).
    if (p[0] === 'm') {
      const v = moveVec(d, mx, my, k)
      if (v) moveHeld(d.path, v[0], v[2], v[1])
    } else if (p === 's') {
      const f = Math.min(50, Math.max(0.02, 2 ** ((mx - my) / 120)))
      sizeHeld(d.path, f, f, f)
    } else if (p[0] === 's') {
      const f = Math.min(50, Math.max(0.02, 2 ** ((mx * d.dir!.x + my * d.dir!.y) / 100)))
      const s = [1, 1, 1]
      s[d.k!] = f
      sizeHeld(d.path, s[0], s[2], s[1])
    } else {
      const th = turnOf(d, e)
      // The canvas's axes are the scene's with two swapped: the turn runs
      // the other way round in them.
      turnHeld(d.path, [d.axis![0], d.axis![2], d.axis![1]], -th)
    }
    return
  }
  if (p === 'f') {
    // A camera's focal point (Brian 2026-11-09): where it goes, the camera
    // looks, and its focus is how far that is. Across the floor; Shift
    // lifts or lowers it.
    const a = models.aimAt?.(d.key, e.clientX, e.clientY, e.shiftKey)
    if (a) { ms.setPose(d.dk, a.q); ms.setLens(d.dk, { focus: a.focus }) }
    return
  }
  if (d.mine) {
    const o = d.mine
    if (p === 'my') {
      // Straight up and down: how high it floats over its card.
      const v = moveVec(d, mx, my, k)
      if (!v) return
      // (The other selected ones as far, each from where it was.)
      for (const l of [{ dk: d.dk, h0: o.h0 }, ...o.lift]) {
        const h = Math.max(0, l.h0 + v[1])
        ms.setFloat(l.dk, h > 0.01 ? Math.round(h * 100) / 100 : null)
      }
    } else if (p === 's') {
      // Right or up grows it, left or down shrinks it: twice as big per 120 px.
      o.size?.write(Math.min(8, Math.max(0.1, o.size.k0 * 2 ** ((mx - my) / 120))))
    } else if (p[0] === 's' && quarterable(o.url)) {
      // Stretched along one of the axes it came with: out along it grows,
      // twice per 100 px. Shown as it goes, kept when let go.
      const f: [number, number, number] = [1, 1, 1]
      f[d.k!] = Math.min(50, Math.max(0.02, 2 ** ((mx * d.dir!.x + my * d.dir!.y) / 100)))
      o.stretched = f
      stretchPreview.now = { key: d.key, f, until: Infinity }
    } else if (p[0] === 'r' && quarterable(o.url)) {
      // Turned as it stands now: shown as it goes, kept when let go.
      const ax = d.axis!
      const th = turnOf(d, e)
      const sn = Math.sin(th / 2)
      o.turned = [ax[0] * sn, ax[1] * sn, ax[2] * sn, Math.cos(th / 2)]
      turnPreview.now = { key: d.key, q: o.turned, until: Infinity }
    }
    return
  }
  if (p[0] === 'm') {
    const v = moveVec(d, mx, my, k)
    if (!v) return
    // (No floor under it: a model goes down to and through the ground, so
    // a terrain can lie as the floor, Brian 2026-11-13.)
    for (const h of [d, ...d.with]) ms.setPlace(h.dk, { dx: h.p0.dx + v[0], dy: h.p0.dy + v[2], h: h.p0.h + v[1] })
  } else if (p === 's') {
    // Right or up grows it, left or down shrinks it: twice as big per 120 px.
    const f = 2 ** ((mx - my) / 120)
    for (const h of [d, ...d.with]) ms.setSetSize(h.dk, Math.min(50, Math.max(0.02, h.k0 * f)))
  } else if (p[0] === 's') {
    // Stretch along one of its own axes: out along it grows, twice per 100 px.
    const t = mx * d.dir!.x + my * d.dir!.y
    for (const h of [d, ...d.with]) {
      const s: [number, number, number] = [...h.s0]
      s[d.k!] = Math.min(50, Math.max(0.02, h.s0[d.k!] * 2 ** (t / 100)))
      ms.setStretch(h.dk, s)
    }
  } else {
    const ax = d.axis!
    const th = turnOf(d, e)
    const sn = Math.sin(th / 2)
    const turn: Q = [ax[0] * sn, ax[1] * sn, ax[2] * sn, Math.cos(th / 2)]
    for (const h of [d, ...d.with]) ms.setPose(h.dk, mul(turn, h.q0))
  }
}

/** The handles' keys are for the 3D view: tipped into 3D, or looking
 *  straight down with a model of a set shown live there selected
 *  (utils/liveTop). */
const keysLive = () => isTilted(useTiltStore.getState()) || flatLiveSelected()

/** W move, E rotate, R scale, in the 3D view (not while typing). */
function onKey(e: KeyboardEvent) {
  if (e.ctrlKey || e.metaKey || e.altKey) return
  // + and - size the handles (Brian 2026-11-12), held down too.
  const step = e.code === 'Equal' || e.code === 'NumpadAdd' || e.key === '+' ? 1 : e.code === 'Minus' || e.code === 'NumpadSubtract' || e.key === '-' ? -1 : 0
  if (step) {
    if (!keysLive() || useManip.getState().through) return
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
    e.preventDefault(); e.stopImmediatePropagation()
    const m = useManip.getState()
    m.set({ size: Math.min(MANIP_SIZE_MAX, Math.max(MANIP_SIZE_MIN, (m.size || 1) * MANIP_SIZE_STEP ** step)) })
    return
  }
  if (e.repeat) return
  const mode = e.code === 'KeyW' ? 'move' : e.code === 'KeyE' ? 'rotate' : e.code === 'KeyR' ? 'scale' : null
  if (!mode || !keysLive()) return
  const t = e.target as HTMLElement | null
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
  e.preventDefault(); e.stopImmediatePropagation()
  useManip.getState().set({ mode })
}

function onUp(e: PointerEvent) {
  if (eatUp) { eatUp = false; eatClick = true; e.preventDefault(); e.stopImmediatePropagation(); return }
  if (!drag) return
  e.preventDefault(); e.stopImmediatePropagation()
  // Moved back onto its own card (Brian 2026-11-10): out of the set, on
  // its card again, turning, as before it was put there.
  // (Let go with the pointer over that card, as it is seen.)
  // A turn made on its own card: kept with the 3D model's file, on top of
  // how it is squared up. The copy in the hand shows it till the new one
  // is in.
  if (drag.mine?.turned && quarterable(drag.mine.url)) {
    const url = drag.mine.url, ms = useModelScaleStore.getState()
    ms.setQuarter(url, freeTurn(ms.quarterOf[url], drag.mine.turned))
    turnPreview.now = { key: drag.key, q: drag.mine.turned, until: quarterStamp(url) }
  }
  // A stretch made there: kept with the file too, and its size on its
  // card left as it was let go (a card fits a new shape anew).
  if (drag.mine?.stretched && quarterable(drag.mine.url)) {
    const url = drag.mine.url, ms = useModelScaleStore.getState(), o = drag.mine
    const before = quarterStamp(url)
    ms.setQuarter(url, stretchBy(ms.quarterOf[url], o.stretched!))
    const size = o.size
    stretchPreview.now = {
      key: drag.key, f: o.stretched!, until: quarterStamp(url),
      refit: quarterStamp(url) !== before && size?.plain ? r => { if (Number.isFinite(r) && r > 0 && Math.abs(r - 1) > 1e-4) size.write(Math.min(8, Math.max(0.1, size.k0 * r))) } : undefined,
    }
  }
  if (!drag.path && !drag.mine && drag.part[0] === 'm' && useModelScaleStore.getState().placeOf[drag.dk]) {
    const id = drag.key.slice(drag.key.indexOf(':') + 1)
    const el = document.querySelector(drag.key.startsWith('node:') ? `[data-freenode][data-id="${id}"]` : `[data-group-card][data-id="${id}"]`)
    const r = el?.getBoundingClientRect()
    if (r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) useModelScaleStore.getState().setPlace(drag.dk, null)
  }
  drag = null
  hover = null
  models.manipHot?.(null, null)
  setCursor(null)
  eatClick = true
}

function onClick(e: MouseEvent) {
  if (!eatClick) return
  eatClick = false
  e.preventDefault(); e.stopImmediatePropagation()
}

type Handlers = { onDown: typeof onDown; onMove: typeof onMove; onUp: typeof onUp; onClick: typeof onClick; onKey: typeof onKey }
const w = (typeof window !== 'undefined' ? window : undefined) as (Window & { __area3dHandles?: Handlers }) | undefined
if (w) {
  const first = !w.__area3dHandles
  w.__area3dHandles = { onDown, onMove, onUp, onClick, onKey }
  if (first) {
    const h = () => w.__area3dHandles!
    w.addEventListener('pointerdown', e => h().onDown(e), true)
    w.addEventListener('pointermove', e => h().onMove(e), true)
    w.addEventListener('pointerup', e => h().onUp(e), true)
    w.addEventListener('pointercancel', e => h().onUp(e), true)
    w.addEventListener('click', e => h().onClick(e), true)
    w.addEventListener('keydown', e => h().onKey?.(e), true)
  }
}
