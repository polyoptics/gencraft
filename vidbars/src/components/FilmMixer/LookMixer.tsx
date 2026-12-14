import React, { useEffect, useRef, useState } from 'react'
import type { ProjectGroup } from '../../store/boardsStore'
import { useFreeNodeStore, type FreeNodeData } from '../../store/freeNodeStore'
import { useUndoCoordinator } from '../../store/undoCoordinator'
import { useResolvedMedia } from '../../utils/useResolvedMedia'
import type { DockedClip } from '../../utils/filmShots'
import { CanvasMirror } from '../UI/CanvasMirror'
import { EFFECTS, effectParams, knownKind, type ParamDef } from '../../utils/fx/effects'
import { runChain, type ChainItem } from '../../utils/fx/chain'
import { useAuxStore } from '../../utils/fx/aiEffects'
import { MOTION_SIDE, clipStill, motionAttach, motionPlay, motionRange, motionRest, motionSeek, setStillAt, useClipMotion, useStillAt } from '../../utils/fx/clipMotion'
import { makeClip } from '../../utils/fx/clipRun'
import { saveCanvasImage } from '../../utils/saveImage'
import { diskFileUrl } from '../../utils/diskUrl'
import { cardFaceSize, createMediaCard } from '../../utils/cardGrid'
import { markNew } from '../../utils/newCards'
import { styleEffects, styleOf, tweakedItems } from '../../utils/styleCard'
import { clearShots, drawAhead, giveLook as giveLookTo, mixerHands, resetShotParam, saveShotAsNewLook, saveShotToStyle, setShotTweak } from '../../utils/lookMix'

/** The LOOK MIXER (Brian 2026-11-13: "a general mix-all tool, centered
 *  around using the looks, modifying the settings, and applying them across
 *  shots"). Shown in the Film Look node whenever what is docked to it is not
 *  the film's own shots: any deck of pictures, videos and GIFs, plus Style
 *  cards (utils/styleCard) for its looks.
 *
 *  Each shot wears a look (the first Style card until another is given to
 *  it) and can change any of that look's settings for itself; a change made
 *  with several shots selected goes to all of them. "Save to the Style card"
 *  makes the shot's settings the look's own. Shots play through their look
 *  (utils/fx/clipMotion: drawn ahead of the playhead and kept), one after
 *  another. Bake makes the finished shots, at full size, as a new deck below
 *  the mixer.
 *
 *  What each shot wears is kept on the node (FreeNodeData.lookMix), by the
 *  shot's key; the looks themselves live on their Style cards.
 *
 *  Laid out at the mixer page's own size and scaled as one, like the film's
 *  mixer, so nothing in it reflows as the node is zoomed or resized. */

const W = 1240, H = 838
const ASIDE = 340
/** How long a still holds when the deck plays through. */
const STILL_HOLD_S = 2
/** A bake renders at up to this long edge (a strip Run's own size). */
const BAKE_SIDE = 8192

const C = {
  bg: '#0f1113', panel: '#171a1d', panel2: '#1f2327', line: '#2a2f34', text: '#d8dde2', dim: '#8a939b', accent: '#e0703a', warn: '#e8b44a', sel: '#8fd3ff',
}

type Source = Extract<ChainItem, { kind: 'source' }>
type Shots = NonNullable<FreeNodeData['lookMix']>['shots']

const moves = (c: DockedClip) => c.kind === 'video' || !!c.gif
const keyOf = (nodeId: string, c: DockedClip) => `mix:${nodeId}:${c.key}`

/** A shot as the first picture of a chain. */
function sourceOf(c: DockedClip): Source {
  const still = c.kind === 'image' ? c.url : c.poster ?? ''
  return {
    id: `shot:${c.key}`, kind: 'source', url: still, label: c.label,
    ...(moves(c) ? { video: c.url } : {}),
    ...(c.kind === 'video' ? { clipIn: c.in || undefined, clipOut: Number.isFinite(c.out) ? c.out : undefined } : {}),
    ...(c.gif ? { gif: true } : {}),
  }
}

const btn: React.CSSProperties = {
  height: 26, padding: '0 10px', borderRadius: 4, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
  color: C.text, background: C.panel2, border: `1px solid ${C.line}`, display: 'inline-flex', alignItems: 'center', gap: 6,
}
const lit = (on: boolean): React.CSSProperties => ({ ...btn, ...(on ? { background: '#2e4878', border: '1px solid #8cbeff', color: '#cfe2ff' } : {}) })

export function LookMixer({ nodeId, clips, styles, fit, width }: {
  nodeId: string; clips: DockedClip[]; styles: ProjectGroup[]; fit: number; width: number
}) {
  const shots: Shots = useFreeNodeStore(s => s.nodes[nodeId]?.lookMix?.shots) ?? EMPTY
  const [index, setIndex] = useState(0)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [playing, setPlaying] = useState(false)
  // ── What plays (the film look mixer's own transport): an in and out point
  // per shot, looping, the neighbours' ends to judge the cuts, the selection
  // as one run. Ranges are kept with the tool on this computer. ──
  const rangeStore = `vidbars.lookMix.ranges.${nodeId}`
  const [ranges, setRanges] = useState<Record<string, { a?: number; b?: number }>>(() => {
    try { return JSON.parse(localStorage.getItem(rangeStore) ?? '{}') } catch { return {} }
  })
  useEffect(() => { try { localStorage.setItem(rangeStore, JSON.stringify(ranges)) } catch { /* not kept */ } }, [ranges, rangeStore])
  const [loop, setLoop] = useState(true)
  /** Neighbours: seconds of the shot before and after (0 off, Infinity whole shots). */
  const [nb, setNb] = useState(0)
  const [selPlay, setSelPlay] = useState(false)
  /** The run being played, when it is more than the shot itself. */
  const seq = useRef<{ segs: { k: number; a: number; b: number }[]; pos: number; home: number } | null>(null)
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null)
  const [bake, setBake] = useState<{ text: string; stop: boolean } | null>(null)
  const bakeStop = useRef(false)
  const i = Math.min(index, Math.max(0, clips.length - 1))
  const clip = clips[i]
  const selected = sel.size ? sel : new Set(clip ? [clip.key] : [])

  // ── Which look a shot wears, and the chain it plays ──
  const styleFor = (c: DockedClip): ProjectGroup | null => {
    const want = shots[c.key]?.style
    return styles.find(g => g.id === want) ?? styles[0] ?? null
  }
  const itemsFor = (c: DockedClip): ChainItem[] => {
    const g = styleFor(c)
    const look = styleOf(g ?? undefined)
    return [sourceOf(c), ...(look ? tweakedItems(look.items, shots[c.key]?.tweaks) : [])]
  }
  const current = clip ? styleFor(clip) : null
  const currentItems = clip ? itemsFor(clip) : null
  const itemsSig = currentItems ? JSON.stringify(currentItems) : ''

  // ── The picture: a moving shot through the motion engine, a still once ──
  const curKey = clip ? keyOf(nodeId, clip) : ''
  const curRef = useRef(curKey)
  const stillAt = useStillAt(s => (curKey ? s.at[curKey] ?? 0 : 0))
  // Played or scrubbed frames are up (false again once a still frame is picked).
  const m0Engaged = useClipMotion(s => !!(curKey && s.byKey[curKey]?.engaged))
  curRef.current = curKey
  useEffect(() => {
    if (!clip || !currentItems) { setCanvas(null); return }
    if (moves(clip)) {
      // A moving shot shows its still frame through the look at once (one
      // frame is seconds; the whole clip is many minutes of drawing), and
      // its own frames from the moment it is played, scrubbed or drawn.
      let dead = false, moved = false
      motionAttach(curKey, currentItems, c => { if (curRef.current === curKey) { moved = true; setCanvas(c) } })
      const had = useClipMotion.getState().byKey[curKey]
      if (had && had.engaged && had.drawn > 0) motionSeek(curKey, had.frame)
      // The still is one real frame of the shot (the one picked on the bar
      // under the picture, the first by default): its poster is a thumbnail.
      const first = currentItems[0] as Source
      const draw = () => {
        if (moved || useClipMotion.getState().byKey[curKey]?.engaged) return
        void clipStill(first, stillAt).then(url => {
          if (dead || moved || !(url || first.url)) return
          const still: ChainItem[] = [{ ...first, url: url ?? first.url, video: undefined }, ...currentItems.slice(1)]
          return runChain(still, MOTION_SIDE, false, { live: true }).then(r => {
            if (!dead && !moved && r.outputs[0]) setCanvas(r.outputs[0].canvas)
          })
        })
      }
      draw()
      const off = useAuxStore.subscribe((s, p) => { if (s.version !== p.version) draw() })
      return () => { dead = true; off() }
    }
    // A still: rendered once per change, and again as a drawing tool's
    // result lands.
    let dead = false
    const draw = () => void runChain(currentItems, MOTION_SIDE, false, { live: true }).then(r => {
      if (!dead && r.outputs[0]) setCanvas(r.outputs[0].canvas)
    })
    draw()
    const off = useAuxStore.subscribe((s, p) => { if (s.version !== p.version) draw() })
    return () => { dead = true; off() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curKey, itemsSig, stillAt, m0Engaged])

  // Every other shot that has been played keeps its frames, following its
  // look as it changes; a shot no longer docked lets them go.
  const engines = useClipMotion(s => s.byKey)
  useEffect(() => {
    const docked = new Map(clips.map(c => [keyOf(nodeId, c), c]))
    for (const k of Object.keys(engines)) {
      if (!k.startsWith(`mix:${nodeId}:`) || k === curKey) continue
      // A shot that came off the tool keeps what was drawn (a deck lifted by
      // mistake and set back is as it was); only its look is no longer followed.
      const c = docked.get(k)
      if (c) motionAttach(k, itemsFor(c))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips, shots, styles])
  // The panel going off screen (zoomed away) does not let the shots' frames
  // go: drawing ahead carries on, and they are here when it comes back. A
  // shot that was playing is paused.
  useEffect(() => () => {
    for (const [k, v] of Object.entries(useClipMotion.getState().byKey)) if (k.startsWith(`mix:${nodeId}:`) && v.playing) motionPlay(k, false)
  }, [nodeId])

  // ── Playing through the deck: a shot plays to its end, then the next ──
  const m = useClipMotion(s => (curKey ? s.byKey[curKey] : undefined))
  const goTo = (k: number, keepSel = false) => {
    const prev = clip ? keyOf(nodeId, clip) : ''
    if (prev && useClipMotion.getState().byKey[prev]?.playing) motionPlay(prev, false)
    setIndex(k)
    if (!keepSel) { setSel(new Set()); seq.current = null }
  }
  const viewOf = (k: number) => (clips[k] ? useClipMotion.getState().byKey[keyOf(nodeId, clips[k])] : undefined)
  /** The run that plays: the shot (or the selection), with the neighbours' ends around it. */
  const buildRun = () => {
    const main = selPlay && sel.size > 1 ? clips.map((_, k) => k).filter(k => sel.has(clips[k].key)) : [i]
    const segs = main.map(k => { const r = ranges[clips[k].key]; return { k, a: r?.a ?? 0, b: r?.b != null ? r.b + 1 : Infinity } })
    if (nb > 0 && main.length) {
      const p = main[0] - 1, n = main[main.length - 1] + 1
      const frames = (k: number) => (isFinite(nb) ? Math.round(nb * (viewOf(k)?.fps ?? 24)) : Infinity)
      if (p >= 0) { const v = viewOf(p), L = v ? v.end - v.first : null; segs.unshift({ k: p, a: L != null && frames(p) < L ? L - frames(p) : 0, b: Infinity }) }
      if (n < clips.length) segs.push({ k: n, a: 0, b: frames(n) })
    }
    return segs.length > 1 ? { segs, pos: Math.max(0, segs.findIndex(x => x.k === i)), home: i } : null
  }
  const arrive = useRef(false)
  /** A shot played to the end of its part: what comes next. */
  const advance = () => {
    const q = seq.current
    if (q) {
      q.pos = (q.pos + 1) % q.segs.length
      arrive.current = true
      if (q.segs[q.pos].k !== i) goTo(q.segs[q.pos].k, true)
      else motionRange(curKey, q.segs[q.pos].a, q.segs[q.pos].b, true)
      return
    }
    if (loop) return
    if (i + 1 < clips.length) { arrive.current = true; goTo(i + 1, true) }
    else { setPlaying(false); motionPlay(curKey, false) }
  }
  // Play begins: the run is set out. It ends: back to the shot it began on.
  useEffect(() => {
    if (playing) {
      seq.current = buildRun()
      const q = seq.current
      if (q && q.segs[q.pos].k !== i) { arrive.current = true; goTo(q.segs[q.pos].k, true) }
    } else if (seq.current) {
      const home = seq.current.home
      seq.current = null
      if (home !== i && clips[home]) setIndex(home)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, nb, selPlay])
  useEffect(() => {
    if (!clip) return
    if (!moves(clip)) {
      if (!playing) return
      const t = window.setTimeout(() => { if (seq.current || !loop) advance() }, STILL_HOLD_S * 1000)
      return () => window.clearTimeout(t)
    }
    // Only a shot that is played (or was playing) is touched: pausing one that
    // never played would start drawing its whole clip just for being looked at.
    const q = seq.current?.segs[seq.current.pos]
    const own = ranges[clip.key]
    const part = q && q.k === i ? q : { a: own?.a ?? 0, b: own?.b != null ? own.b + 1 : Infinity }
    motionRange(curKey, part.a || null, part.b, arrive.current)
    arrive.current = false
    if (playing || useClipMotion.getState().byKey[curKey]?.playing) motionPlay(curKey, playing)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curKey, playing, ranges])
  const lastFrame = useRef<number | null>(null)
  useEffect(() => {
    if (!m || !playing || !clip || !moves(clip)) { lastFrame.current = m?.frame ?? null; return }
    // Wrapped round from its last frame to its first: on to the next shot.
    const lo = Math.min(m.end - 1, m.first + (m.lo ?? 0)), hi = Math.max(lo + 1, Math.min(m.end, m.first + (m.hi ?? Infinity)))
    if (lastFrame.current === hi - 1 && m.frame === lo && hi - lo > 1) advance()
    lastFrame.current = m.frame
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m?.frame])

  // ── Writing what the shots wear (utils/lookMix: the connector writes
  // through the same) ──
  const checkpoint = () => useUndoCoordinator.getState().checkpoint()
  const giveLook = (styleId: string) => giveLookTo(nodeId, selected, styleId)
  const setTweak = (effectId: string, change: { key: string; v: number } | { text: string } | null) =>
    setShotTweak(nodeId, selected, effectId, change === null ? null : 'text' in change ? { text: change.text } : { params: { [change.key]: change.v } })
  const resetParam = (effectId: string, key: string) => resetShotParam(nodeId, selected, effectId, key)
  const clearShot = () => clearShots(nodeId, selected)
  const saveToStyle = () => { if (clip) saveShotToStyle(nodeId, clip.key, styles) }
  /** The picture shown now, small, as a new look's face. */
  const faceNow = () => (canvas && canvas.width > 0 ? downsized(canvas, 1024) : null)
  const saveAsNew = () => {
    if (!clip || !current) return
    // Named after the look it came from ("Film look 2"); the card is renamed like any card.
    void saveShotAsNewLook(nodeId, clip.key, styles, { face: faceNow(), wearers: selected, docked: clips.map(c => c.key) })
  }

  // ── Selecting shots ──
  const pick = (k: number, e: React.MouseEvent) => {
    const c = clips[k]
    if (e.shiftKey && clip) {
      const [a, b] = [Math.min(i, k), Math.max(i, k)]
      setSel(new Set(clips.slice(a, b + 1).map(x => x.key)))
      return
    }
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected)
      if (next.has(c.key) && next.size > 1) next.delete(c.key); else next.add(c.key)
      setSel(next)
      goTo(k, true)
      return
    }
    goTo(k)
  }

  // ── Baking ──
  const runBake = async (which: DockedClip[]) => {
    if (bake || !which.length) return
    bakeStop.current = false
    setBake({ text: 'Starting…', stop: false })
    setPlaying(false)
    const node = useFreeNodeStore.getState().nodes[nodeId]
    const made: { url: string; video: boolean; label: string }[] = []
    let failed = 0, lastError = ''
    for (const [n, c] of which.entries()) {
      if (bakeStop.current) break
      const items = itemsFor(c)
      const name = `${c.label} ${styleFor(c)?.name ?? 'look'}`.trim()
      const say = (t: string) => setBake({ text: `Shot ${n + 1} of ${which.length} · ${c.label}${t ? ` · ${t}` : ''}`, stop: bakeStop.current })
      say('')
      if (moves(c)) {
        const r = await makeClip(items, BAKE_SIDE, name, () => bakeStop.current, say, false)
        if ('url' in r) made.push({ url: r.url, video: !!r.video, label: name })
        else if ('error' in r) { failed++; lastError = r.error }
      } else {
        const r = await runChain(items, BAKE_SIDE, false)
        const out = r.outputs[0]
        if (!out) { failed++; lastError = r.error ?? 'nothing came out'; continue }
        const small = window.vidbarsDesktop ? null : downsized(out.canvas, 2048)
        const saved = await saveCanvasImage(out.canvas, 'effect', name, 'jpeg', 0.95, true)
        const url = saved.path ? diskFileUrl(saved.path) : small
        if (url) made.push({ url, video: false, label: name })
        else { failed++; lastError = saved.error ?? 'not saved' }
      }
    }
    // The finished shots as one deck below the mixer, in the deck's order.
    if (made.length && node) {
      const size = cardFaceSize()
      const perRow = 8
      const x0 = node.x + size.w / 2, y0 = node.y + node.height + size.h
      checkpoint()
      const ids = made.map((r, k) => createMediaCard(
        { cx: x0 + (k % perRow) * size.w, cy: y0 + Math.floor(k / perRow) * size.h },
        [{ media: { url: r.url, type: r.video ? 'video' : 'image', originalName: r.label }, label: r.label }]))
      markNew(ids)
    }
    const stopped = bakeStop.current
    setBake({ text: `${made.length} made${failed ? `, ${failed} failed: ${lastError}` : ''}${stopped ? ' (stopped)' : ''}`, stop: false })
    window.setTimeout(() => setBake(null), failed ? 12000 : 5000)
  }

  // ── Drawing shots ahead: every frame of a moving shot through its look,
  // in the background, one shot after another. Its drawn layers are kept by
  // the drawing tool, so Play, a frame pick and the mixing dials (Line mix,
  // Shading mix) then come up without drawing anything again. ──
  const drawShots = (list: DockedClip[], on: boolean) => drawAhead(nodeId, clips, styles, list.map(c => c.key), on)
  const drawnOf = (c: DockedClip): { drawn: number; of: number; error?: string } | null => {
    const e = engines[keyOf(nodeId, c)]
    if (!e || !moves(c)) return null
    return { drawn: e.drawn, of: Math.max(0, e.end - e.first), ...(e.error ? { error: e.error } : {}) }
  }
  const movers = clips.filter(moves)
  // How full a shot's thumbnail is (0 dim, 1 lit: Brian 2026-12-14, "the icons
  // are dimmed, and they fill up to the top"). The shot being drawn fills in
  // two parts: its drawing steps as each one's layers land (most of the time
  // goes there, and no frame is finished until all have), then its frames.
  const auxVersion = useAuxStore(s => s.version)
  const activeKey = movers.map(c => keyOf(nodeId, c)).find(k => { const e = engines[k]; return !!e && !!e.note && !e.error && e.drawn < Math.max(1, e.end - e.first) }) ?? ''
  const stage = useRef({ key: '', v0: 0 })
  if (stage.current.key !== activeKey) stage.current = { key: activeKey, v0: auxVersion }
  const fillOf = (c: DockedClip): { fill: number; state: 'idle' | 'queued' | 'drawing' | 'done' | 'error' } => {
    if (!moves(c)) return { fill: 1, state: 'idle' }
    const k = keyOf(nodeId, c)
    const e = engines[k]
    if (!e) return { fill: 0, state: 'idle' }
    const of = Math.max(1, e.end - e.first)
    const frames = Math.min(1, e.drawn / of)
    if (e.error) return { fill: frames, state: 'error' }
    if (e.end > e.first && e.drawn >= of) return { fill: 1, state: 'done' }
    if (k === activeKey) {
      const steps = Math.max(1, itemsFor(c).filter(x => x.kind === 'effect' && x.effect !== 'linemix' && x.effect !== 'shademix').length)
      const drawnSteps = frames > 0 ? 1 : Math.min(1, (auxVersion - stage.current.v0) / steps)
      return { fill: 0.8 * drawnSteps + 0.2 * frames, state: 'drawing' }
    }
    return { fill: frames, state: e.drawAll ? 'queued' : 'idle' }
  }
  const readyCount = movers.filter(c => { const d = drawnOf(c); return !!d && d.of > 0 && d.drawn >= d.of }).length
  const drawingAll = movers.some(c => engines[keyOf(nodeId, c)]?.drawAll && !(engines[keyOf(nodeId, c)]?.error))

  // ── Lent to the connector while the mixer is open (utils/lookMix) ──
  const hands = useRef({ runBake, clips, bake, selected, i, playing, faceNow, goTo })
  hands.current = { runBake, clips, bake, selected, i, playing, faceNow, goTo }
  useEffect(() => {
    mixerHands.set(nodeId, {
      bake: keys => {
        const h = hands.current
        if (h.bake && !/made/.test(h.bake.text)) return false
        void h.runBake(keys ? h.clips.filter(c => keys.includes(c.key)) : h.clips)
        return true
      },
      stop: () => { bakeStop.current = true; setBake(b => (b ? { ...b, stop: true } : b)) },
      bakeState: () => { const b = hands.current.bake; return b ? { text: b.text, running: !/made/.test(b.text) } : null },
      show: (key, select) => {
        const h = hands.current
        const k = h.clips.findIndex(c => c.key === key)
        if (k < 0) return
        h.goTo(k, true)
        setSel(new Set(select?.length ? select : []))
      },
      play: on => setPlaying(on),
      showing: () => { const h = hands.current; return { key: h.clips[h.i]?.key ?? null, selected: [...h.selected], playing: h.playing } },
      face: () => hands.current.faceNow(),
    })
    return () => { mixerHands.delete(nodeId) }
  }, [nodeId])

  // ── The look's settings, for the side panel ──
  const look = styleOf(current ?? undefined)
  const rows = look ? styleEffects(tweakedItems(look.items, clip ? shots[clip.key]?.tweaks : undefined)) : []
  const tweaked = (effectId: string, key: string) => !!(clip && shots[clip.key]?.tweaks?.[effectId]?.params && key in shots[clip.key]!.tweaks![effectId].params!)
  const usedBy = (id: string) => clips.filter(c => (styleFor(c)?.id) === id).length
  // Each look its own colour along the film: a card coloured by hand keeps
  // its colour; Style cards in their type's colour take one each from the
  // mixer's set, in the order they are docked.
  const colourOf = (g: ProjectGroup | null) => (!g ? '#3a4046' : g.ownColor && g.color ? g.color : LOOK_COLOURS[Math.max(0, styles.indexOf(g)) % LOOK_COLOURS.length])
  const len = m ? Math.max(1, m.end - m.first) : 1
  const moving = !!(m && clip && moves(clip))
  /** The frame on show, from the shot's first. */
  const at = m ? (m.engaged ? m.frame - m.first : Math.round(stillAt * Math.max(0, len - 1))) : 0
  const range = clip ? ranges[clip.key] : undefined
  const inAt = range?.a ?? 0, outAt = Math.min(len - 1, range?.b ?? len - 1)
  /** Go to a frame: the shot's own when it is drawn, else that one frame through the look. */
  const frameTo = (f: number) => {
    if (!m || !moving) return
    const to = Math.max(0, Math.min(len - 1, Math.round(f)))
    if (playing) setPlaying(false)
    if (m.drawn >= len) motionSeek(curKey, m.first + to)
    else { if (m.playing) motionPlay(curKey, false); setStillAt(curKey, len > 1 ? to / (len - 1) : 0); motionRest(curKey) }
  }
  const setRange = (p: { a?: number | null; b?: number | null } | null) => {
    if (!clip) return
    setRanges(all => {
      const next = { ...all }, r = { ...(all[clip.key] ?? {}) }
      if (!p) delete next[clip.key]
      else {
        if (p.a !== undefined) { if (p.a === null || p.a <= 0) delete r.a; else r.a = p.a }
        if (p.b !== undefined) { if (p.b === null || p.b >= len - 1) delete r.b; else r.b = p.b }
        if (r.a != null && r.b != null && r.b <= r.a) { if (p.a !== undefined) delete r.b; else delete r.a }
        if (r.a == null && r.b == null) delete next[clip.key]; else next[clip.key] = r
      }
      return next
    })
  }
  // The keys of the film look mixer, while the pointer is over this one.
  const over = useRef(false)
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = e => {
    if (!over.current || e.ctrlKey || e.metaKey || e.altKey) return
    const t = e.target as HTMLElement | null
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable || (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range' && (t as HTMLInputElement).type !== 'checkbox'))) return
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key
    const did = (): boolean => {
      switch (k) {
        case ' ': setPlaying(p => !p); return true
        case 'ArrowLeft': frameTo(at - 1); return true
        case 'ArrowRight': frameTo(at + 1); return true
        case 'ArrowUp': goTo(Math.max(0, i - 1)); return true
        case 'ArrowDown': goTo(Math.min(clips.length - 1, i + 1)); return true
        case 'Home': frameTo(inAt); return true
        case 'End': frameTo(outAt); return true
        case 'i': setRange({ a: e.shiftKey ? null : at }); return true
        case 'o': setRange({ b: e.shiftKey ? null : at }); return true
        case 'l': setLoop(v => !v); return true
        case 'n': setNb(v => (v ? 0 : 2)); return true
        case 'p': setSelPlay(v => !v); return true
        default: return false
      }
    }
    if (did()) { e.preventDefault(); e.stopPropagation() }
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [])
  const total = clips.reduce((a, c) => a + lenOf(c), 0) || 1

  return (
    <div data-look-mixer="" onPointerDown={e => e.stopPropagation()} onPointerEnter={() => { over.current = true }} onPointerLeave={() => { over.current = false }}
      style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: C.bg }}>
      <div style={{
        position: 'absolute', top: 0, left: (width - W * fit) / 2, width: W, height: H, transform: `scale(${fit})`, transformOrigin: '0 0',
        display: 'grid', gridTemplateColumns: `1fr ${ASIDE}px`, gridTemplateRows: 'auto auto 1fr', color: C.text,
        fontFamily: 'system-ui, sans-serif', fontSize: 13,
      }}>
        {/* ── Header: bake ── */}
        <header style={{ gridColumn: '1 / 3', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', height: 43, boxSizing: 'border-box', borderBottom: `1px solid ${C.line}`, background: C.panel }}>
          <b style={{ fontSize: 14 }}>Look mixer</b>
          <span style={{ color: C.dim }}>{clips.length} shot{clips.length === 1 ? '' : 's'} · {styles.length} look{styles.length === 1 ? '' : 's'}</span>
          <span data-look-mixer-status style={{ marginLeft: 12, color: C.warn, fontSize: 12, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{bake?.text ?? ''}</span>
          {bake && !/made/.test(bake.text)
            ? <button data-look-mixer-stop style={btn} onClick={() => { bakeStop.current = true; setBake(b => (b ? { ...b, stop: true } : b)) }}>Stop</button>
            : <>
                <button data-look-mixer-bake="selected" style={btn} title="Make the selected shots at full size, as a new deck below the mixer"
                  onClick={() => void runBake(clips.filter(c => selected.has(c.key)))}>Bake selected ({selected.size})</button>
                <button data-look-mixer-bake="all" style={btn} title="Make every shot at full size, as a new deck below the mixer"
                  onClick={() => void runBake(clips)}>Bake all</button>
              </>}
        </header>

        {/* ── Looks, the deck as a film, the shots ── */}
        <div style={{ gridColumn: '1 / 3', borderBottom: `1px solid ${C.line}`, background: C.panel, padding: '6px 12px 4px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6, minHeight: 26 }}>
            <span style={{ color: C.dim, fontSize: 11, letterSpacing: '.08em', marginRight: 4 }}>LOOKS</span>
            {styles.length === 0 && (
              <span data-look-mixer-no-looks style={{ color: C.dim }}>Dock a Style card with the deck (right-click a loop strip: Make a Style card).</span>
            )}
            {styles.map(g => (
              <button key={g.id} data-look-mixer-look={g.name}
                title={`Give this look to the ${selected.size === 1 ? 'selected shot' : `${selected.size} selected shots`}`}
                onClick={() => giveLook(g.id)}
                style={{ ...btn, fontWeight: 600, border: `1px solid ${current?.id === g.id ? '#fff' : C.line}` }}>
                <i style={{ width: 10, height: 10, borderRadius: 2, background: colourOf(g), display: 'inline-block' }} />
                {g.name}<span style={{ color: C.dim, fontWeight: 400 }}>{usedBy(g.id)}</span>
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', height: 16, borderRadius: 3, overflow: 'hidden', background: C.panel2, marginBottom: 6 }}>
            {clips.map((c, k) => (
              <div key={c.key} onClick={e => pick(k, e)} title={c.label} style={{
                width: `${(lenOf(c) / total) * 100}%`, cursor: 'pointer', boxSizing: 'border-box',
                background: colourOf(styleFor(c)), borderRight: `1px solid ${C.bg}`,
                outline: k === i ? '2px solid #fff' : selected.has(c.key) ? `2px solid ${C.sel}` : 'none', outlineOffset: -2,
              }} />
            ))}
          </div>
          <style>{`
            @keyframes lmx-rise { from { background-position: 0 160%; } to { background-position: 0 -80%; } }
            @keyframes lmx-wait { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
            @keyframes lmx-flash { 0% { opacity: 0.85; } 100% { opacity: 0; } }
          `}</style>
          <div style={{ display: 'flex', gap: 4, overflowX: 'auto', paddingBottom: 4 }}>
            {clips.map((c, k) => (
              <Tile key={c.key} clip={c} on={k === i} picked={selected.has(c.key)} colour={colourOf(styleFor(c))}
                changed={!!Object.keys(shots[c.key]?.tweaks ?? {}).length} ready={drawnOf(c)} fill={fillOf(c)} onClick={e => pick(k, e)} />
            ))}
          </div>
        </div>

        {/* ── The picture and its transport ── */}
        <section style={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}>
          <div style={{ flex: 1, minHeight: 0, position: 'relative', background: '#0a0b0c', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {canvas && <CanvasMirror source={canvas} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />}
            {clip && (
              <div style={{ position: 'absolute', left: 10, top: 8, fontFamily: 'ui-monospace, monospace', fontSize: 12, textShadow: '0 1px 2px #000' }}>
                {clip.label}{current ? ` · ${current.name}` : ' · no look'}
              </div>
            )}
            {m?.note && (
              <div data-look-mixer-note style={{ position: 'absolute', right: 10, top: 8, fontSize: 12, color: C.dim, textShadow: '0 1px 2px #000' }}>{m.note}</div>
            )}
            {m?.error && (
              <div style={{ position: 'absolute', left: 10, bottom: 8, fontSize: 12, color: C.warn, textShadow: '0 1px 2px #000' }}>{m.error}</div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderTop: `1px solid ${C.line}`, background: C.panel, fontVariantNumeric: 'tabular-nums' }}>
            <button style={btn} onClick={() => goTo(Math.max(0, i - 1))} title="The shot before (Up)">▲ shot</button>
            <button data-look-mixer-first style={btn} disabled={!moving} onClick={() => frameTo(inAt)} title="The shot's first frame, or its in point (Home)">|◀</button>
            <button data-look-mixer-step="back" style={btn} disabled={!moving} onClick={() => frameTo(at - 1)} title="Step back a frame (Left)">◀|</button>
            <button data-look-mixer-play={playing ? 'on' : 'off'} style={{ ...lit(playing), width: 64, justifyContent: 'center' }} onClick={() => setPlaying(p => !p)} title="Play or pause (Space)">{playing ? 'Pause' : 'Play'}</button>
            <button data-look-mixer-step="on" style={btn} disabled={!moving} onClick={() => frameTo(at + 1)} title="Step on a frame (Right)">|▶</button>
            <button data-look-mixer-last style={btn} disabled={!moving} onClick={() => frameTo(outAt)} title="The shot's last frame, or its out point (End)">▶|</button>
            <button style={btn} onClick={() => goTo(Math.min(clips.length - 1, i + 1))} title="The shot after (Down)">shot ▼</button>
            <div data-look-mixer-scrub
              title={m ? 'Click or drag to go to a frame. A drawn shot follows the pointer frame by frame; one not drawn yet shows that one frame through the look, in seconds' : ''}
              onPointerDown={e => {
                if (!m || !clip || !moves(clip) || e.button !== 0) return
                // Click or drag: a shot that is playing, or all drawn, shows its own frame under
                // the pointer as it moves. Otherwise one frame through the look (seconds), not
                // the whole clip (many minutes), and only where the drag ends up resting.
                const bar = e.currentTarget
                bar.setPointerCapture(e.pointerId)
                const go = (x: number) => {
                  const r = bar.getBoundingClientRect()
                  const at = Math.max(0, Math.min(1, (x - r.left) / r.width))
                  const v = useClipMotion.getState().byKey[curKey]
                  if (!v) return
                  if (v.playing || v.drawn >= len) motionSeek(curKey, v.first + Math.min(len - 1, Math.floor(at * len)))
                  else { setStillAt(curKey, at); motionRest(curKey) }
                }
                go(e.clientX)
                const move = (ev: PointerEvent) => go(ev.clientX)
                const up = () => { bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up) }
                bar.addEventListener('pointermove', move)
                bar.addEventListener('pointerup', up)
                bar.addEventListener('pointercancel', up)
              }}
              style={{ flex: 1, height: 18, background: C.panel2, borderRadius: 3, position: 'relative', overflow: 'hidden', cursor: m ? 'pointer' : 'default', touchAction: 'none' }}>
              {moving && inAt > 0 && <div data-look-mixer-out-of-range style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${(inAt / len) * 100}%`, background: 'repeating-linear-gradient(45deg, rgba(0,0,0,.55) 0 4px, rgba(0,0,0,.25) 4px 8px)', zIndex: 2, pointerEvents: 'none' }} />}
              {moving && outAt < len - 1 && <div data-look-mixer-out-of-range style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: `${((len - 1 - outAt) / len) * 100}%`, background: 'repeating-linear-gradient(45deg, rgba(0,0,0,.55) 0 4px, rgba(0,0,0,.25) 4px 8px)', zIndex: 2, pointerEvents: 'none' }} />}
              {m && <div style={{ position: 'absolute', left: 0, top: 12, height: 6, width: `${(m.drawn / len) * 100}%`, background: 'rgba(140,190,255,0.35)' }} />}
              {m && <div style={{ position: 'absolute', left: 0, top: 0, height: 12, width: `${(m.engaged ? (m.frame - m.first + 1) / len : stillAt) * 100}%`, background: '#4a90c8' }} />}
            </div>
            <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, width: 96, textAlign: 'right' }}>{m && clip && moves(clip) ? `${(m.engaged ? m.frame - m.first : Math.round(stillAt * Math.max(0, len - 1))) + 1} / ${len}` : 'still'}</span>
            <button data-look-mixer-draw style={lit(!!m?.drawAll)} disabled={!m}
              title="Draw every frame of the selected shots through their looks, in the background, so they play smoothly"
              onClick={() => drawShots(clips.filter(c => selected.has(c.key)), !m?.drawAll)}>{m && m.drawn >= len ? 'Drawn' : 'Draw'}</button>
            <button data-look-mixer-draw-all style={lit(drawingAll || (movers.length > 0 && readyCount >= movers.length))} disabled={!movers.length}
              title={`Draw every shot through its look ahead of time, one after another, so each plays at once and its mixing dials are live. A shot takes many minutes the first time; what is drawn is kept. ${readyCount} of ${movers.length} shots are ready. Click again to stop`}
              onClick={() => drawShots(clips, !drawingAll)}>{readyCount >= movers.length && movers.length ? 'All drawn' : drawingAll ? `Drawing ${readyCount}/${movers.length}` : `Draw all shots ${readyCount}/${movers.length}`}</button>
            <span style={{ color: C.dim, fontSize: 12 }}>{i + 1} / {clips.length}</span>
          </div>
          <div data-look-mixer-loops style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px 6px', background: C.panel, fontSize: 12, fontVariantNumeric: 'tabular-nums', flexWrap: 'wrap' }}>
            <button data-look-mixer-in style={lit(range?.a != null)} disabled={!moving} onClick={() => setRange({ a: at })} title="In point at this frame: the shot loops from here (I; Shift+I clears it)">[ in</button>
            <button data-look-mixer-out style={lit(range?.b != null)} disabled={!moving} onClick={() => setRange({ b: at })} title="Out point at this frame: the shot loops up to here (O; Shift+O clears it)">out ]</button>
            <button data-look-mixer-range-clear style={btn} disabled={!range} onClick={() => setRange(null)} title="Clear this shot's in and out points">×</button>
            {range && moving && <span data-look-mixer-range style={{ color: C.warn, fontFamily: 'ui-monospace, monospace' }}>{inAt + 1}–{outAt + 1}</span>}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', marginLeft: 8 }} title="Loop (L). Off: play on into the next shots">
              <input data-look-mixer-loop type="checkbox" checked={loop} onChange={e => setLoop(e.target.checked)} /> loop</label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 8 }} title="Play the end of the shot before and the start of the shot after too, each with its own look, to judge the cuts (N)">neighbours
              <select data-look-mixer-neighbours value={String(nb)} onChange={e => setNb(Number(e.target.value))} style={{ background: C.panel2, color: C.text, border: `1px solid ${C.line}`, borderRadius: 3, fontSize: 12 }}>
                <option value="0">off</option><option value="1">1 s</option><option value="2">2 s</option><option value="Infinity">whole shots</option>
              </select></label>
            <button data-look-mixer-play-selection style={{ ...lit(selPlay), marginLeft: 8 }} onClick={() => setSelPlay(v => !v)}
              title="Play every selected shot in a row, each with its own look, looping (P). Select shots with Ctrl-click (add or take away) or Shift-click (a run)">Play selection{sel.size > 1 ? ` (${sel.size})` : ''}</button>
          </div>
        </section>

        {/* ── The side panel: the shot's look and its settings ── */}
        <aside data-look-mixer-panel style={{ borderLeft: `1px solid ${C.line}`, background: C.panel, overflowY: 'auto', padding: '8px 12px', minHeight: 0 }}>
          <div style={{ color: C.dim, fontSize: 11, letterSpacing: '.08em' }}>
            {selected.size > 1 ? <>CHANGES GO TO <b style={{ color: C.sel, letterSpacing: 0 }}>{selected.size} SHOTS</b></> : <>SHOT <b style={{ color: C.text, letterSpacing: 0 }}>{clip?.label}</b></>}
          </div>
          <div style={{ margin: '8px 0 6px', padding: 8, border: `1px solid ${C.line}`, borderRadius: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
            <i style={{ width: 10, height: 10, borderRadius: 2, background: colourOf(current), display: 'inline-block' }} />
            <b>{current?.name ?? 'no look'}</b>
          </div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
            <button style={btn} disabled={!look} title="Make this shot's settings the look's own, for every shot that wears it" onClick={saveToStyle}>Save to the Style card</button>
            <button data-look-mixer-save-new style={btn} disabled={!look} title="Keep this shot's settings as a new look: a Style card of its own, docked beside this one. The look it came from stays as it is" onClick={saveAsNew}>Save as a new look</button>
            <button style={btn} title="Back to the look as it is on its Style card" onClick={clearShot}>Clear changes</button>
            <button style={btn} title="Select every shot, so changes go to all of them" onClick={() => setSel(new Set(clips.map(c => c.key)))}>All shots</button>
          </div>
          {!look && <div style={{ color: C.dim }}>No look on this shot yet.</div>}
          {rows.map(r => {
            const def = EFFECTS[knownKind(r.effect)]
            const vals = effectParams(def.kind, r.params)
            return (
              <div key={r.id} data-look-mixer-effect={def.label} style={{ marginBottom: 10, marginLeft: r.depth * 10, opacity: r.off ? 0.45 : 1 }}>
                <div style={{ color: def.color, fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase', margin: '6px 0 4px' }}>{def.glyph} {def.label}{r.off ? ' (off)' : ''}</div>
                {def.kind === 'segment' && (
                  <SegmentWords value={r.text ?? ''} onCommit={text => { checkpoint(); setTweak(r.id, { text }) }} />
                )}
                {def.params.map(p => (
                  <Slider key={p.key} p={p} v={vals[p.key]} changed={tweaked(r.id, p.key)}
                    onStart={checkpoint}
                    onChange={v => setTweak(r.id, { key: p.key, v })}
                    onReset={() => resetParam(r.id, p.key)} />
                ))}
              </div>
            )
          })}
        </aside>
      </div>
    </div>
  )
}

const EMPTY: Shots = {}

/** The film mixer's look colours (its mixer.html), for looks that have none of their own. */
const LOOK_COLOURS = ['#5fb3e8', '#e0a040', '#d95f5f', '#7fc98b', '#b58ae6', '#e07ab8', '#4fc4b8', '#c9c14a']

const lenOf = (c: DockedClip) => (c.kind === 'video' ? (Number.isFinite(c.out) ? Math.max(0.1, c.out - c.in) : 4) : STILL_HOLD_S)

function downsized(src: HTMLCanvasElement, side: number): string | null {
  if (!src.width) return null
  const k = Math.min(1, side / Math.max(src.width, src.height))
  const c = document.createElement('canvas')
  c.width = Math.round(src.width * k); c.height = Math.round(src.height * k)
  c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.92)
}

const Slider: React.FC<{ p: ParamDef; v: number; changed: boolean; onStart: () => void; onChange: (v: number) => void; onReset: () => void }> = ({ p, v, changed, onStart, onChange, onReset }) => (
  <div data-look-mixer-param={p.label} style={{ display: 'grid', gridTemplateColumns: '1fr 64px 16px', gap: '2px 6px', alignItems: 'center', padding: '2px 0' }}>
    <span style={{ gridColumn: '1 / 4', color: changed ? C.sel : C.text }}>{p.label}</span>
    <input type="range" min={p.min} max={p.max} step={p.step} value={v}
      onPointerDown={onStart}
      onChange={e => onChange(Number(e.target.value))} style={{ accentColor: C.accent, width: '100%' }} />
    <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, textAlign: 'right', overflow: 'hidden', whiteSpace: 'nowrap' }}>
      {p.names ? p.names[Math.round((v - p.min) / p.step)] ?? v : v.toFixed(p.step >= 1 ? 0 : 2)}
    </span>
    <span title="Back to the look's own value" onClick={onReset} style={{ cursor: 'pointer', color: changed ? C.text : C.line }}>↺</span>
  </div>
)

/** A Segment card's words for this shot (who is in it). Written on leaving
 *  the box: every change draws the masks again. */
const SegmentWords: React.FC<{ value: string; onCommit: (t: string) => void }> = ({ value, onCommit }) => {
  const [t, setT] = useState(value)
  const [seen, setSeen] = useState(value)
  if (seen !== value) { setSeen(value); setT(value) }
  return (
    <textarea value={t} rows={2} onChange={e => setT(e.target.value)} onBlur={() => { if (t !== value) onCommit(t) }}
      placeholder="What to find, e.g. person"
      style={{ width: '100%', boxSizing: 'border-box', background: C.panel2, color: C.text, border: `1px solid ${C.line}`, borderRadius: 4, fontFamily: 'inherit', fontSize: 12, padding: 4, resize: 'vertical' }} />
  )
}

const Tile: React.FC<{ clip: DockedClip; on: boolean; picked: boolean; colour: string; changed: boolean; ready: { drawn: number; of: number; error?: string } | null; fill: { fill: number; state: 'idle' | 'queued' | 'drawing' | 'done' | 'error' }; onClick: (e: React.MouseEvent) => void }> = ({ clip, on, picked, colour, changed, ready, fill, onClick }) => {
  const full = !!ready && ready.of > 0 && ready.drawn >= ready.of
  const src = useResolvedMedia(clip.poster ?? (clip.kind === 'image' ? clip.url : null))
  return (
    <div data-look-mixer-shot={clip.label} onClick={onClick} title={`${clip.label}\nClick: this shot · Shift: a run of shots · Ctrl: add or take away`} style={{
      width: 120, flexShrink: 0, cursor: 'pointer', borderRadius: 4, overflow: 'hidden', boxSizing: 'border-box',
      border: `2px solid ${on ? '#fff' : picked ? C.sel : 'transparent'}`, background: C.panel2,
    }}>
      {/* The thumbnail fills from the bottom as the shot is drawn: dim and
          grey below the line it has not reached, lit above nothing. A shot
          never asked to draw (idle, nothing drawn) is shown plain. */}
      <div data-look-mixer-fill={fill.state} style={{ height: 62, position: 'relative', overflow: 'hidden', background: '#2a2c38' }}>
        {(() => {
          const plain = fill.state === 'idle' && fill.fill === 0
          const pic: React.CSSProperties = { position: 'absolute', inset: 0, background: src ? `#222 url("${src}") center / cover` : '#2a2c38' }
          const top = `${(1 - fill.fill) * 100}%`
          return (
            <>
              <div style={{ ...pic, filter: plain ? 'none' : 'grayscale(1) brightness(0.38)', animation: fill.state === 'queued' ? 'lmx-wait 2.4s ease-in-out infinite' : 'none' }} />
              {!plain && <div style={{ ...pic, clipPath: `inset(${top} 0 0 0)`, transition: 'clip-path 1.2s cubic-bezier(.2,.8,.2,1)' }} />}
              {fill.state === 'drawing' && (
                <>
                  {/* the waterline, and light running up through the lit part */}
                  <div style={{ position: 'absolute', left: 0, right: 0, top, height: 2, marginTop: -1, background: '#bfe0ff', boxShadow: '0 0 8px 2px rgba(140,190,255,0.9)', transition: 'top 1.2s cubic-bezier(.2,.8,.2,1)' }} />
                  <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(0deg, transparent 0%, rgba(160,205,255,0.35) 50%, transparent 100%)', backgroundSize: '100% 60%', backgroundRepeat: 'no-repeat', animation: 'lmx-rise 1.8s linear infinite', mixBlendMode: 'screen' }} />
                </>
              )}
              {fill.state === 'done' && <div style={{ position: 'absolute', inset: 0, animation: 'lmx-flash 0.9s ease-out 1', background: 'rgba(200,230,255,0.9)', opacity: 0, pointerEvents: 'none' }} />}
            </>
          )
        })()}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '2px 5px', fontSize: 11 }}>
        <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{clip.label}</b>
        {changed && <span title="This shot has its own settings" style={{ color: C.sel }}>●</span>}
        {ready?.error ? <span data-look-mixer-ready="error" title={`Could not draw: ${ready.error}`} style={{ color: C.warn }}>!</span>
          : full ? <span data-look-mixer-ready="yes" title="Drawn: plays at once" style={{ color: '#7fd18c' }}>✓</span>
          : ready && ready.drawn > 0 ? <span data-look-mixer-ready="part" title={`${ready.drawn} of ${ready.of} frames drawn`} style={{ color: C.dim, fontFamily: 'ui-monospace, monospace' }}>{Math.floor((ready.drawn / Math.max(1, ready.of)) * 100)}%</span> : null}
        <span style={{ color: C.dim, fontFamily: 'ui-monospace, monospace' }}>{clip.gif ? 'GIF' : clip.kind === 'video' ? 'vid' : 'pic'}</span>
      </div>
      <div style={{ height: 4, background: colour }} />
    </div>
  )
}
