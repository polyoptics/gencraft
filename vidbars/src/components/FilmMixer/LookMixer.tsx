import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectGroup } from '../../store/boardsStore'
import { useCanvasStore } from '../../store/canvasStore'
import { useFreeNodeStore, type FreeNodeData } from '../../store/freeNodeStore'
import { useUndoCoordinator } from '../../store/undoCoordinator'
import { useResolvedMedia } from '../../utils/useResolvedMedia'
import type { DockedClip } from '../../utils/filmShots'
import { CanvasMirror } from '../UI/CanvasMirror'
import { EFFECTS, effectParams, hexOf, knownKind, type ParamDef } from '../../utils/fx/effects'
import { runChain, type ChainItem } from '../../utils/fx/chain'
import { CAST_MOST, dialRedraws, useAuxStore, type CastMember } from '../../utils/fx/aiEffects'
import { MOTION_SIDE, clipStill, figureSpread, motionAttach, motionFrameAt, motionHolds, motionPlay, motionRange, motionRest, motionSeek, motionStale, setStillAt, useClipMotion, useStillAt } from '../../utils/fx/clipMotion'
import { makeClip } from '../../utils/fx/clipRun'
import { saveCanvasImage } from '../../utils/saveImage'
import { diskFileUrl } from '../../utils/diskUrl'
import { cardFaceSize, createMediaCard } from '../../utils/cardGrid'
import { markNew } from '../../utils/newCards'
import { styleEffects, styleOf, tweakedItems } from '../../utils/styleCard'
import { deckGifShots, makeDeckMovie } from '../../utils/makeGif'
import { LookChips } from './LookChips'
import { LookSetups } from './LookSetups'
import { setCast, setFore, withCast, type MixView, copyShotTo, keepForShots, sameChange, shotChanged, shotUndecided, writeMix, clearShots, drawAhead, giveLook as giveLookTo, mixerHands, resetShotParam, saveShotAsNewLook, saveShotToStyle, setShotTweak,
  canRender, renderFirst, renderOpen, startRender, stopRender, useLookRender } from '../../utils/lookMix'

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

/** The side panel: one column of settings, each further one, and the least the picture keeps. */
const ASIDE = 340, ASIDE_MORE = 308, ASIDE_MIN = 280, STAGE_MIN = 420, STAGE_EASY = 860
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

/** A second picture of the shot on show, at the same frame as the first: the
 *  look to compare with (B), the mask, the source under the wipe. A moving
 *  shot whose own frames are up follows them frame by frame through its own
 *  motion engine; otherwise it is the one still frame, through `items`. */
function useFollower(on: boolean, key: string, items: ChainItem[] | null, moving: boolean, engaged: boolean, rel: number, stillAt: number): HTMLCanvasElement | null {
  const [cv, setCv] = useState<HTMLCanvasElement | null>(null)
  const sig = on && items ? JSON.stringify(items) : ''
  useEffect(() => {
    if (!on || !items) { setCv(null); return }
    let dead = false
    if (moving && engaged) {
      motionAttach(key, items, c => { if (!dead) setCv(c) })
      motionSeek(key, rel, true)
      return () => { dead = true }
    }
    const first = items[0] as Source
    const draw = () => void (moving ? clipStill(first, stillAt) : Promise.resolve(first.url as string | null)).then(url => {
      if (dead || !(url || first.url)) return
      return runChain([{ ...first, url: url ?? first.url, video: undefined }, ...items.slice(1)], MOTION_SIDE, false, { live: true }).then(r => {
        if (!dead && r.outputs[0]) setCv(r.outputs[0].canvas)
      })
    })
    draw()
    const off = useAuxStore.subscribe((s, p) => { if (s.version !== p.version) draw() })
    return () => { dead = true; off() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, key, sig, moving, engaged, stillAt])
  useEffect(() => { if (on && moving && engaged) motionSeek(key, rel, true) }, [on, key, moving, engaged, rel])
  return on ? cv : null
}

/** A mask (white where the thing is) as red light over the picture. */
/** Is this a mask (grey, mostly black and white), not the picture passed on
 *  while its mask is still being found? */
function looksLikeMask(source: HTMLCanvasElement): boolean {
  const t = document.createElement('canvas')
  t.width = 32; t.height = 32
  const g = t.getContext('2d', { willReadFrequently: true })!
  g.drawImage(source, 0, 0, 32, 32)
  const d = g.getImageData(0, 0, 32, 32).data
  let coloured = 0
  for (let k = 0; k < d.length; k += 4) if (Math.max(d[k], d[k + 1], d[k + 2]) - Math.min(d[k], d[k + 1], d[k + 2]) > 14) coloured++
  return coloured < 16
}
const MaskTint: React.FC<{ source: HTMLCanvasElement; style?: React.CSSProperties; onFound: (found: boolean) => void }> = ({ source, style, onFound }) => {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c || !source.width) return
    const real = looksLikeMask(source)
    onFound(real)
    c.width = source.width; c.height = source.height
    const g = c.getContext('2d')!
    if (!real) return
    g.drawImage(source, 0, 0)
    g.globalCompositeOperation = 'multiply'
    g.fillStyle = '#ff2030'
    g.fillRect(0, 0, c.width, c.height)
  }, [source])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return <canvas ref={ref} data-look-mixer-mask style={{ display: 'block', ...style }} />
}

const FLAGS = ['red', 'amber', 'blue'] as const
const FLAG_COLOUR: Record<string, string> = { red: '#ff4d4d', amber: '#ffb020', blue: '#4da3ff' }

export function LookMixer({ nodeId, clips, styles, fit, width, W, H }: {
  nodeId: string; clips: DockedClip[]; styles: ProjectGroup[]; fit: number; width: number
  /** The size it lays itself out at, drawn at `fit`. (Zoomed far out the tool's title bar takes more of its height:
   *  the picture then gets the width left over.) */
  W: number; H: number
}) {
  const shots: Shots = useFreeNodeStore(s => s.nodes[nodeId]?.lookMix?.shots) ?? EMPTY
  const lookColours = useFreeNodeStore(s => s.nodes[nodeId]?.lookMix?.looks?.colours)
  // Where the artist was (shot, frame, how it is looked at): kept with the tool on this computer.
  const viewStore = `vidbars.lookMix.view.${nodeId}`
  const was = useRef<{ shot?: string; at?: number; lookB?: string; wipe?: number; zoom?: number; loop?: boolean; nb?: number }>(null as never)
  if (!was.current) { try { was.current = JSON.parse(localStorage.getItem(viewStore) ?? '{}') ?? {} } catch { was.current = {} } }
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
  const [loop, setLoop] = useState(was.current.loop ?? true)
  /** Neighbours: seconds of the shot before and after (0 off, Infinity whole shots). */
  const [nb, setNb] = useState((was.current.nb ?? 0) >= 1e9 ? Infinity : was.current.nb ?? 0)
  const [selPlay, setSelPlay] = useState(false)
  // ── Looking closer (the film look mixer's own): look B to compare with,
  // a wipe against the source, the mask the look draws its figure from,
  // zoom. ──
  const [showB, setShowB] = useState(false)
  /** Look B: a Style card's id, or '' for this shot before its own changes. */
  const [lookB, setLookB] = useState(was.current.lookB ?? '')
  const [maskOn, setMaskOn] = useState(false)
  const [maskFound, setMaskFound] = useState(false)
  const [wipeOn, setWipeOn] = useState(false)
  const [wipe, setWipe] = useState(was.current.wipe ?? 0.5)
  /** 0: fit; 1, 2: one or two screen pixels per picture pixel. */
  const [zoom, setZoom] = useState(was.current.zoom ?? 0)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [sharp, setSharp] = useState<{ of: string; canvas: HTMLCanvasElement } | null>(null)
  /** The run being played, when it is more than the shot itself. */
  const seq = useRef<{ segs: { k: number; a: number; b: number }[]; pos: number; home: number } | null>(null)
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null)
  const [bake, setBake] = useState<{ text: string; stop: boolean } | null>(null)
  const bakeStop = useRef(false)
  // ── The renderer (electron/lookRender.cjs): in the desktop app, drawing every shot and baking are done by a
  // program of its own, which goes on with VidBars closed. The mixer starts its jobs and shows how they stand. ──
  useLookRender(s => s.off)
  const viaRenderer = canRender()
  const rv = useLookRender(s => s.byNode[nodeId])
  /** A shot as the tool's newest draw job has it, when that job drew (or draws) the look it wears now. */
  const jobShot = (c: DockedClip) => {
    const v = rv?.draw?.shots[c.key]
    return v && v.look === rv!.looks[c.key] ? v : null
  }
  /** How a job stands, in a line: what it says, and why the first shot that could not be drawn could not. */
  const jobLine = (j: NonNullable<typeof rv>['draw']): string => {
    if (!j) return ''
    const bad = Object.values(j.shots).find(v => v.state === 'failed') ?? Object.values(j.shots).find(v => v.state === 'stuck')
    const now = Object.values(j.shots).filter(v => v.state === 'drawing').map(v => `${v.label}: ${v.note ?? `${v.drawn}/${v.of}`}`).join(', ')
    return `${j.note ?? ''}${now ? ` · ${now}` : ''}${bad?.error ? ` · ${bad.label}: ${bad.error}` : ''}`
  }
  const renderLine = renderOpen(rv?.bake) ? `Baking on its own, VidBars can be closed · ${jobLine(rv!.bake)}`
    : renderOpen(rv?.draw) ? `Drawing on its own, VidBars can be closed · ${jobLine(rv!.draw)}`
    : rv?.bake && rv.bake.finished && Date.now() - rv.bake.finished < 10 * 60_000 ? `Bake ${rv.bake.state === 'done' ? 'done' : rv.bake.state} · ${jobLine(rv.bake)}`
    : rv?.draw && rv.draw.state === 'failed' ? jobLine(rv.draw) : ''
  // The shot and frame it was left on, as soon as that shot is docked.
  const back = useRef(false)
  if (!back.current && clips.length) {
    back.current = true
    const k = clips.findIndex(c => c.key === was.current.shot)
    if (k >= 0) {
      if (was.current.at && !useClipMotion.getState().byKey[keyOf(nodeId, clips[k])]) setStillAt(keyOf(nodeId, clips[k]), was.current.at)
      if (k !== index) setIndex(k)
    }
  }
  const i = Math.min(index, Math.max(0, clips.length - 1))
  const clip = clips[i]
  const selected = sel.size ? sel : new Set(clip ? [clip.key] : [])

  // ── Which look a shot wears, and the chain it plays ──
  const cast = useFreeNodeStore(s => s.nodes[nodeId]?.lookMix?.cast)
  const fore = useFreeNodeStore(s => s.nodes[nodeId]?.lookMix?.fore)
  const styleFor = (c: DockedClip): ProjectGroup | null => {
    const want = shots[c.key]?.style
    return styles.find(g => g.id === want) ?? styles[0] ?? null
  }
  const itemsFor = (c: DockedClip): ChainItem[] => {
    const g = styleFor(c)
    const look = styleOf(g ?? undefined)
    return [sourceOf(c), ...(look ? withCast(tweakedItems(look.items, shots[c.key]?.tweaks), cast, fore) : [])]
  }
  const current = clip ? styleFor(clip) : null
  const currentItems = clip ? itemsFor(clip) : null
  const itemsSig = currentItems ? JSON.stringify(currentItems) : ''

  // ── The picture: a moving shot through the motion engine, a still once ──
  const curKey = clip ? keyOf(nodeId, clip) : ''
  const curRef = useRef(curKey)
  const stillAt = useStillAt(s => (curKey ? s.at[curKey] ?? 0 : 0))
  // Played or scrubbed frames are up (false again once a still frame is picked).
  // (Its own frames: asked to play or draw is not enough while the one at the playhead is not drawn yet.
  // One from before a slider moved counts: it stays up until the new one is made.)
  const m0Engaged = useClipMotion(s => !!(curKey && s.byKey[curKey]?.engaged && motionHolds(curKey)))
  const shownKey = useRef('')
  curRef.current = curKey
  useEffect(() => {
    if (!clip || !currentItems) { setCanvas(null); return }
    // Another shot: the one before does not stay up while this one's picture is made.
    if (shownKey.current !== curKey) { shownKey.current = curKey; setCanvas(null) }
    if (moves(clip)) {
      // A moving shot shows its still frame through the look at once (one
      // frame is seconds; the whole clip is many minutes of drawing), and
      // its own frames from the moment it is played, scrubbed or drawn.
      let dead = false, moved = false
      motionAttach(curKey, currentItems, c => { if (curRef.current === curKey) { moved = true; setCanvas(c) } })
      const had = useClipMotion.getState().byKey[curKey]
      if (had && had.engaged && motionHolds(curKey)) motionSeek(curKey, had.frame)
      // The still is one real frame of the shot (the one picked on the bar
      // under the picture, the first by default): its poster is a thumbnail.
      const first = currentItems[0] as Source
      // (Looking at a frame of its own that is not drawn: that frame, not the first.)
      const at = had?.engaged && had.end - had.first > 1 ? (had.frame - had.first) / (had.end - had.first - 1) : stillAt
      const draw = () => {
        const v = useClipMotion.getState().byKey[curKey]
        if (moved || (v?.engaged && motionHolds(curKey))) return
        void clipStill(first, at).then(url => {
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

  // The shot being looked at is the renderer's next, when it is still waiting its turn.
  const drawJob = renderOpen(rv?.draw) ? rv!.draw!.id : ''
  useEffect(() => {
    if (!clip || !drawJob) return
    const t = window.setTimeout(() => renderFirst(nodeId, clip.key), 1500)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curKey, drawJob])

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
      if (p >= 0) { const v = viewOf(p)
        // (Not opened yet: its length by its in and out points, or its whole length would play.)
        const L = v ? v.end - v.first : moves(clips[p]) && Number.isFinite(clips[p].out) ? Math.round(lenOf(clips[p]) * (m?.fps ?? 24)) : null
        segs.unshift({ k: p, a: L != null && frames(p) < L ? L - frames(p) : 0, b: Infinity }) }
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
    // (`!!m`: a shot that opens only now is given its part then.)
  }, [curKey, playing, ranges, !!m])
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
  const setTweak = (effectId: string, change: { key: string; v: number } | { text: string } | null) => {
    // A change is to this shot's own look: that is what is on show from here.
    setShowB(false)
    setShotTweak(nodeId, selected, effectId, change === null ? null : 'text' in change ? { text: change.text } : { params: { [change.key]: change.v } })
  }
  const resetParam = (effectId: string, key: string) => resetShotParam(nodeId, selected, effectId, key)
  // A changed look, and what should happen to the change (the film look mixer's four choices). Shots with the
  // very same change are one decision.
  const changedNow = !!clip && shotChanged(shots, styles, clip.key), undecided = !!clip && shotUndecided(shots, styles, clip.key)
  const same = clip && undecided ? sameChange(shots, styles, clip.key, clips.map(c => c.key)) : clip ? [clip.key] : []
  const waiting = clips.filter(c => shotUndecided(shots, styles, c.key))
  const [naming, setNaming] = useState<string | null>(null)
  const [said, setSaid] = useState<{ of: string; text: string } | null>(null)
  const [hint, setHint] = useState('')
  const tell = (text: string) => { if (clip) setSaid({ of: clip.key, text }) }
  /** Play selection: on, the selected shots play in a row from the first of them. */
  const playSelection = () => {
    if (selPlay) { setSelPlay(false); return }
    const first = clips.findIndex(c => sel.has(c.key))
    if (sel.size < 2 || first < 0) { tell('Select two or more shots first: Ctrl-click a shot to add it, Shift-click for a run. Then Play selection (P)'); return }
    setSelPlay(true)
    if (first !== i) goTo(first, true)
    setPlaying(true)
  }
  const saveToStyle = () => { if (clip) { const n = clips.filter(c => styleFor(c)?.id === current?.id).length; saveShotToStyle(nodeId, clip.key, styles, same); tell(`${current?.name} is updated, for the ${n} shot${n === 1 ? '' : 's'} that wear it. Undo puts it back`) } }
  /** The picture shown now, small, as a new look's face. */
  const faceNow = () => (canvas && canvas.width > 0 ? downsized(canvas, 1024) : null)
  const saveAsNew = (name: string) => {
    if (!clip || !current) return
    const key = clip.key
    setNaming(null)
    void saveShotAsNewLook(nodeId, key, styles, { name, face: faceNow(), wearers: undecided ? new Set([...same, ...selected]) : selected, docked: clips.map(c => c.key) })
      .then(r => setSaid({ of: key, text: 'error' in r ? r.error : `Saved as ${name.trim() || 'a new look'}` }))
  }
  const others = clips.filter(c => selected.has(c.key) && c.key !== clip?.key)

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
  const runBake = async (which: DockedClip[], film = false) => {
    if (bake || !which.length) return
    // In the desktop app the bake is the renderer's work, a program of its own: it goes on with VidBars
    // closed, and its movies are set down below the mixer when it is done (utils/lookMix collectBake).
    if (viaRenderer) {
      if (renderOpen(rv?.bake)) return
      setPlaying(false)
      setBake({ text: 'Starting the renderer…', stop: false })
      const r = await startRender(nodeId, which, styles, which.map(c => c.key), 'bake', film)
      setBake('error' in r ? { text: `made 0: ${r.error}`, stop: false } : r.left.length ? { text: `made 0 of ${r.left.join(', ')}: not a file on this computer`, stop: false } : null)
      if ('error' in r || r.left.length) window.setTimeout(() => setBake(null), 12000)
      return
    }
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
      // The film: the finished shots end to end as one movie, each with its
      // own sound (a baked shot carries its clip's), on a card beside them.
      if (film && !bakeStop.current && !failed && made.some(r => r.video)) {
        setBake({ text: 'Joining the shots into one film…', stop: false })
        try { const made_ = ids.filter((x): x is string => !!x); await makeDeckMovie(deckGifShots(made_), `${styles[0]?.name ?? 'Film look'} film`, made_) } catch (err) { failed++; lastError = `the film: ${String((err as Error)?.message ?? err)}` }
      }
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
    if (!moves(c)) return null
    // What the renderer has put on disk for the look the shot wears now counts, engine or none.
    const kept = rv?.drawn[c.key]
    if (!e && rv?.laid[c.key]) return { drawn: 1, of: 1 }
    if (!e) return kept ? { ...kept, ...(jobShot(c)?.state === 'failed' ? { error: jobShot(c)!.error ?? 'could not be drawn' } : {}) } : null
    const of = Math.max(0, e.end - e.first) || kept?.of || 0
    return { drawn: rv?.laid[c.key] ? of : Math.max(e.drawn, kept?.drawn ?? 0), of, ...(e.error ? { error: e.error } : {}) }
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
    if (viaRenderer) {
      const d = drawnOf(c)
      const frames = d && d.of > 0 ? Math.min(1, d.drawn / d.of) : 0
      if (frames >= 1) return { fill: 1, state: 'done' }
      const j = jobShot(c)
      if (j?.state === 'failed') return { fill: frames, state: 'error' }
      if (j && renderOpen(rv?.draw)) return j.state === 'drawing' ? { fill: Math.max(0.06, frames), state: 'drawing' } : { fill: frames, state: 'queued' }
      return { fill: frames, state: 'idle' }
    }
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
  const drawingAll = viaRenderer ? renderOpen(rv?.draw) : movers.some(c => engines[keyOf(nodeId, c)]?.drawAll && !(engines[keyOf(nodeId, c)]?.error))

  // ── Lent to the connector while the mixer is open (utils/lookMix) ──

  // ── The look's settings, for the side panel ──
  const look = styleOf(current ?? undefined)
  const rows = look ? styleEffects(tweakedItems(look.items, clip ? shots[clip.key]?.tweaks : undefined)) : []
  const tweaked = (effectId: string, key: string) => !!(clip && shots[clip.key]?.tweaks?.[effectId]?.params && key in shots[clip.key]!.tweaks![effectId].params!)
  /** Drawing settings this shot has of its own: not changed here, but said, as they make it differ from its look. */
  const lookRows = new Map((look ? styleEffects(look.items) : []).map(x => [x.id, x]))
  const ownDrawing = rows.flatMap(r => {
    const def = EFFECTS[knownKind(r.effect)], was = lookRows.get(r.id)
    if (!was) return []
    const now = effectParams(def.kind, r.params), then = effectParams(def.kind, was.params)
    return [...((r.text ?? '') !== (was.text ?? '') ? [`finds ${r.text}`] : []),
      ...def.params.filter(p => dialRedraws(def.kind, p.key) && now[p.key] !== then[p.key]).map(p => `${p.label} ${p.names?.[Math.round((now[p.key] - p.min) / p.step)] ?? +now[p.key].toFixed(2)}`)]
  })
  // The settings stand in as many columns as it takes to show them all at once. The panel takes the width for that by
  // itself while the picture keeps plenty; its left edge drags it to any width (double-click: by itself again).
  const panelStore = `vidbars.lookMix.panel.${nodeId}`
  const [panelW, setPanelW] = useState<number | null>(() => { try { return Number(localStorage.getItem(panelStore)) || null } catch { return null } })
  const keepPanelW = (w: number | null) => { setPanelW(w); try { if (w) localStorage.setItem(panelStore, String(w)); else localStorage.removeItem(panelStore) } catch { /* private window */ } }
  const dialsOf = (r: { effect: string }) => { const kind = EFFECTS[knownKind(r.effect as never)].kind; return kind === 'depth' ? [] : EFFECTS[kind].params.filter(p => !dialRedraws(kind, p.key)) }
  /** The look's own cards behind the film mixer's groups (its names and order: Background, Figure shading, Figure
   *  outlines...), whichever of them the look has. What no group claims is listed under its card, as before. */
  const groups = useMemo(() => {
    type R = (typeof rows)[number]
    const of = (kind: string, where?: number): R | undefined => rows.find(r => r.effect === kind && (where === undefined || Math.round(effectParams(r.effect, r.params).where) === where))
    const shade = of('shademix'), line = of('linemix')
    const set: { title: string; hint?: string; figure?: boolean; items: [R | undefined, string, string][] }[] = [
      { title: 'Background', items: [[shade, 'bg', 'Hatch lines'], [of('stipple', 1), 'strength', 'Stipple'], [of('halftoneshade', 1), 'strength', 'Halftone']] },
      { title: 'Foreground', hint: 'beside the background', items: fore ? [[shade, 'fore_hatch', 'Hatch lines'], [shade, 'fore_stipple', 'Stipple'], [shade, 'fore_halftone', 'Halftone']] : [] },
      { title: 'Figure shading', figure: true, items: [[shade, 'hatch', 'Hatch lines'], [of('stipple', 0), 'strength', 'Stipple'], [of('halftoneshade', 0), 'strength', 'Halftone']] },
      { title: 'Figure outlines', figure: true, items: [[line, 'outline', 'Outline'], [line, 'outline_size', 'Outline thickness'], [line, 'inside', 'Inside lines'], [line, 'strength', 'All lines'], [line, 'ink', 'Ink'], [line, 'pencil', 'Red pencil']] },
      { title: 'Outline colour', figure: true, items: [[line, 'ink_colour', 'Ink colour'], [line, 'pencil_colour', 'Pencil colour'], [line, 'tint', 'Ink to colour under it'], [line, 'tint_value', 'Shade brightness']] },
      { title: 'Line weight', hint: 'thinner to bolder', items: [[shade, 'bg_weight', 'Background hatch'], [shade, 'hatch_weight', 'Figure hatch'], [line, 'weight', 'Outlines']] },
      { title: 'Ink darkness', hint: 'lighter to darker', items: [[shade, 'bg_dark', 'Background hatch'], [shade, 'hatch_dark', 'Figure hatch'], [line, 'dark', 'Outlines']] },
      { title: 'White highlight marks', items: [[shade, 'light', 'Hatching'], [line, 'light', 'Outlines']] },
      { title: 'See one layer alone', items: [[of('bghatch'), 'show', 'Background hatch'], [of('stipple', 1), 'show', 'Background stipple'], [of('halftoneshade', 1), 'show', 'Background halftone'],
        [of('formhatch'), 'show', 'Figure hatch'], [of('stipple', 0), 'show', 'Figure stipple'], [of('halftoneshade', 0), 'show', 'Figure halftone'], [of('filmline'), 'show', 'Outlines'], [of('segment'), 'cut', 'Cut the figure out']] },
    ]
    const taken = new Set<string>()
    const out = set.map(g => ({ ...g, items: g.items.flatMap(([r, key, label]) => {
      const p = r && EFFECTS[knownKind(r.effect)].params.find(x => x.key === key)
      if (!r || !p) return []
      taken.add(`${r.id}|${key}`)
      return [{ r, p: { ...p, label } }]
    }) })).filter(g => g.items.length)
    return { out, taken }
  }, [rows, fore])
  /** The settings no group shows. (Shading mix's two strengths over both stipples and both halftones only where they are used.) */
  const restOf = (r: (typeof rows)[number]) => dialsOf(r).filter(p => !groups.taken.has(`${r.id}|${p.key}`) && !(r.effect === 'shademix' && (p.key === 'stipple' || p.key === 'halftone' || p.key.startsWith('fore_')) && effectParams('shademix', r.params)[p.key] === 1))
  // Whether the look's figure was found in this shot: without it nothing under Figure changes the picture.
  const [spread, setSpread] = useState<{ key: string; v: number | null }>({ key: '', v: null })
  const drawnKey = clip && m ? `${curKey}|${(current?.id ?? '')}|${rv?.looks[clip.key] ?? ''}|${m.drawn >= (m.end - m.first) || !!rv?.laid[clip.key]}` : ''
  useEffect(() => {
    if (!drawnKey) return
    let on = true
    const t = window.setTimeout(() => { void figureSpread(curKey).then(v => { if (on) setSpread({ key: curKey, v }) }, () => {}) }, 500)
    return () => { on = false; window.clearTimeout(t) }
  }, [drawnKey, curKey])
  const figureName = rows.find(r => r.effect === 'segment')?.text?.trim() ?? ''
  const found = spread.key === curKey ? spread.v : null
  const tall = 290 + groups.out.reduce((a, g) => a + 32 + g.items.length * 24, 0) + rows.reduce((a, r) => { const n = restOf(r).length; return n ? a + 32 + n * 24 : a }, 0)
  const wanted = Math.max(1, Math.ceil(tall / Math.max(200, H - 240)))
  const asideW = Math.round(Math.max(ASIDE_MIN, Math.min(W - STAGE_MIN, panelW ?? ASIDE + ASIDE_MORE * Math.max(0, Math.min(wanted - 1, Math.floor((W - STAGE_EASY - ASIDE) / ASIDE_MORE))))))
  const columns = Math.max(1, Math.min(wanted, 1 + Math.floor((asideW - ASIDE + 40) / ASIDE_MORE)))
  // The tool's resize edge (9 screen pixels, FreeNode edgeZone) and corner (40), in this layout's units.
  const pinScale = useFreeNodeStore(s => s.nodes[nodeId]?.pin?.scale)
  const edgeU = useCanvasStore(s => Math.min(40, Math.ceil(9 / ((pinScale ?? s.zoom) * fit)) + 1))
  const gripU = Math.round(edgeU * (40 / 9)) - edgeU
  const usedBy = (id: string) => clips.filter(c => (styleFor(c)?.id) === id).length
  // Each look its own colour along the film: a card coloured by hand keeps
  // its colour; Style cards in their type's colour take one each from the
  // mixer's set, in the order they are docked.
  const colourOf = (g: ProjectGroup | null) => (!g ? '#3a4046' : lookColours?.[g.id] ? lookColours[g.id] : g.ownColor && g.color ? g.color : LOOK_COLOURS[Math.max(0, styles.indexOf(g)) % LOOK_COLOURS.length])
  const len = m ? Math.max(1, m.end - m.first) : 1
  const moving = !!(m && clip && moves(clip))
  /** The frame on show, from the shot's first. */
  const drawnHere = clip && rv?.laid[clip.key] ? len : m?.drawn ?? 0
  /** Its own frames are up (not the one still frame). */
  const up = !!m && m.engaged && motionHolds(curKey)
  const at = m ? (up ? m.frame - m.first : Math.round(stillAt * Math.max(0, len - 1))) : 0
  const range = clip ? ranges[clip.key] : undefined
  // Look B, the mask and the wipe's source, at the frame on show.
  const src0 = useMemo(() => (clip ? sourceOf(clip) : null), [clip])
  const bStyle = styles.find(g => g.id === lookB) ?? null
  const bLook = styleOf((bStyle ?? current) ?? undefined)
  const bItems: ChainItem[] | null = src0 && bLook ? [src0, ...withCast(bLook.items, cast, fore)] : null
  const sameB = !bItems || itemsSig === JSON.stringify(bItems)
  const segOf = (list: ChainItem[]): ChainItem | null => {
    for (const it of list) {
      if (it.kind !== 'effect') continue
      if (it.effect === 'segment') return it
      const under = it.inputs?.find(x => x.effect === 'segment')
      if (under) return { kind: 'effect', ...under } as ChainItem
      for (const row of it.rows ?? []) { const r = segOf(row); if (r) return r }
    }
    return null
  }
  const seg = currentItems ? segOf(currentItems) : null
  const maskItems: ChainItem[] | null = src0 && seg && seg.kind === 'effect'
    ? [src0, { ...seg, id: `${seg.id}~mask`, off: false, inputs: undefined, rows: undefined, params: { ...seg.params, cut: 0 } } as ChainItem] : null
  const bCanvas = useFollower(showB && !sameB, `${curKey}~B`, bItems, moving, up, at, stillAt)
  const maskCanvas = useFollower(maskOn && !!maskItems, `${curKey}~M`, maskItems, moving, up, at, stillAt)
  const srcCanvas = useFollower(wipeOn, `${curKey}~S`, src0 ? [src0] : null, moving, up, at, stillAt)
  const base = showB && bCanvas ? bCanvas : canvas
  // Zoomed in and paused on a drawn frame: that frame again at full size.
  const sharpOf = zoom > 0 && !playing && moving && up && m ? `${showB && !sameB ? `${curKey}~B` : curKey}|${m.frame}|${showB && !sameB ? JSON.stringify(bItems) : itemsSig}` : ''
  useEffect(() => {
    if (!sharpOf || !m) { setSharp(null); return }
    let dead = false
    const t = window.setTimeout(() => {
      void motionFrameAt(sharpOf.split('|')[0], m.frame, 1920).then(c => { if (!dead && c) setSharp({ of: sharpOf, canvas: c }) })
    }, 250)
    return () => { dead = true; window.clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharpOf])
  const shown = sharp && sharp.of === sharpOf ? sharp.canvas : base
  useEffect(() => { if (!zoom) setPan({ x: 0, y: 0 }) }, [zoom, curKey])
  // Screen pixels per unit of the mixer's own layout, measured off what is
  // drawn (the mixer is scaled to its tool, and the tool by the canvas).
  const stageRef = useRef<HTMLDivElement>(null)
  const [px, setPx] = useState(1)
  useEffect(() => {
    if (!zoom) return
    const read = () => { const el = stageRef.current; if (el && el.offsetWidth) setPx(v => { const n = el.getBoundingClientRect().width / el.offsetWidth; return Math.abs(n - v) > v * 0.005 ? n : v }) }
    read()
    const t = window.setInterval(read, 250)
    return () => window.clearInterval(t)
  }, [zoom])
  // Flags: a mark on a shot, to come back to it.
  const flagOf = (c: DockedClip) => shots[c.key]?.flag
  const setFlag = (flag: (typeof FLAGS)[number] | null) => {
    const keys = [...selected]
    if (!keys.length) return
    checkpoint()
    writeMix(nodeId, all => {
      for (const k of keys) { const r = { ...(all[k] ?? {}) }; if (flag) r.flag = flag; else { delete r.flag; delete r.note } all[k] = r }
      return all
    })
  }
  const setNote = (text: string) => {
    if (!clip) return
    const t = text.trim(), now = shots[clip.key]
    if (t === (now?.note ?? '')) return
    checkpoint()
    writeMix(nodeId, all => {
      const r = { ...(all[clip.key] ?? {}) }
      if (t) { r.note = t; r.flag = r.flag ?? 'blue' } else delete r.note
      all[clip.key] = r
      return all
    })
  }
  const cycleFlag = () => { const f = clip ? flagOf(clip) : undefined; setFlag(!f ? 'red' : f === 'red' ? 'amber' : f === 'amber' ? 'blue' : null) }
  const toFlag = (dir: 1 | -1) => {
    for (let n = 1; n <= clips.length; n++) { const k = (i + dir * n + clips.length * n) % clips.length; if (flagOf(clips[k])) { goTo(k); return } }
  }
  const anyFlag = clips.some(c => !!flagOf(c))
  const bHeld = useRef<number | null>(null)
  // Kept for the next time the mixer opens.
  const viewNow = JSON.stringify({ shot: clip?.key, at: len > 1 ? at / (len - 1) : moving ? 0 : stillAt, lookB, wipe, zoom, loop, nb: isFinite(nb) ? nb : 1e9 })
  useEffect(() => {
    if (!clip) return
    const t = window.setTimeout(() => { try { localStorage.setItem(viewStore, viewNow) } catch { /* not kept */ } }, 400)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewNow])
  const inAt = range?.a ?? 0, outAt = Math.min(len - 1, range?.b ?? len - 1)
  /** Go to a frame: the shot's own when it is drawn, else that one frame through the look. */
  const frameTo = (f: number) => {
    if (!m || !moving) return
    const to = Math.max(0, Math.min(len - 1, Math.round(f)))
    if (playing) setPlaying(false)
    if (motionHolds(curKey, to)) motionSeek(curKey, m.first + to)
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
  // (Here, after everything the connector's hands reach for is defined.)
  const handsNow = () => ({ runBake, clips, bake, rv, renderLine, selected, i, playing, faceNow, goTo, frameTo, setRange, setFlag,
    viewNow: { b: showB, lookB, wipe: wipeOn, wipeAt: wipe, mask: maskOn, zoom, frame: at, in: range?.a ?? null, out: range?.b ?? null, loop, neighbours: nb, playSelection: selPlay, flag: (clip && flagOf(clip)) || null } as MixView })
  const hands = useRef(handsNow())
  hands.current = handsNow()
  useEffect(() => {
    mixerHands.set(nodeId, {
      bake: (keys, film) => {
        const h = hands.current
        if ((h.bake && !/made/.test(h.bake.text)) || renderOpen(h.rv?.bake)) return false
        void h.runBake(keys ? h.clips.filter(c => keys.includes(c.key)) : h.clips, !!film)
        return true
      },
      stop: () => { if (renderOpen(hands.current.rv?.bake)) void stopRender(nodeId, 'bake'); bakeStop.current = true; setBake(b => (b ? { ...b, stop: true } : b)) },
      bakeState: () => {
        const h = hands.current
        if (h.rv?.bake && !h.bake) return { text: h.renderLine || h.rv.bake.note || h.rv.bake.state, running: renderOpen(h.rv.bake) }
        return h.bake ? { text: h.bake.text, running: !/made/.test(h.bake.text) } : null
      },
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
      view: v => {
        const h = hands.current
        if (v.b !== undefined) setShowB(v.b)
        if (v.lookB !== undefined) setLookB(v.lookB)
        if (v.wipe !== undefined) setWipeOn(v.wipe)
        if (v.wipeAt !== undefined) setWipe(Math.max(0, Math.min(1, v.wipeAt)))
        if (v.mask !== undefined) setMaskOn(v.mask)
        if (v.zoom !== undefined) setZoom(v.zoom === 1 || v.zoom === 2 ? v.zoom : 0)
        if (v.loop !== undefined) setLoop(v.loop)
        if (v.neighbours !== undefined) setNb(v.neighbours)
        if (v.playSelection !== undefined) setSelPlay(v.playSelection)
        if (v.frame !== undefined) h.frameTo(v.frame)
        if (v.in !== undefined || v.out !== undefined) h.setRange({ ...(v.in !== undefined ? { a: v.in } : {}), ...(v.out !== undefined ? { b: v.out } : {}) })
        if (v.flag !== undefined) h.setFlag(v.flag)
      },
      viewing: () => hands.current.viewNow,
    })
    return () => { mixerHands.delete(nodeId) }
  }, [nodeId])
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
        case 'p': playSelection(); return true
        case 'b': if (!e.repeat) { bHeld.current = performance.now(); setShowB(v => !v) } return true
        case 'w': setWipeOn(v => !v); return true
        case 'm': setMaskOn(v => !v); return true
        case 'z': setZoom(z => (z + 1) % 3); return true
        case 'f': if (e.shiftKey) setFlag(null); else cycleFlag(); return true
        default: return false
      }
    }
    if (did()) { e.preventDefault(); e.stopPropagation() }
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e)
    // B held (not tapped) is a peek: let go and it is look A again.
    const up_ = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'b' || bHeld.current === null) return
      if (performance.now() - bHeld.current > 350) setShowB(v => !v)
      bHeld.current = null
    }
    window.addEventListener('keydown', on, true)
    window.addEventListener('keyup', up_, true)
    return () => { window.removeEventListener('keydown', on, true); window.removeEventListener('keyup', up_, true) }
  }, [])
  /** A look dragged onto a shot: that shot wears it, or every selected one when it is one of them. */
  const dropLook = (c: DockedClip) => ({
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes(LOOK_DRAG)) { e.preventDefault(); e.stopPropagation() } },
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData(LOOK_DRAG)
      if (!id) return
      e.preventDefault(); e.stopPropagation()
      giveLookTo(nodeId, selected.has(c.key) ? selected : [c.key], id)
    },
  })
  const total = clips.reduce((a, c) => a + lenOf(c), 0) || 1

  return (
    <div data-look-mixer="" onPointerDown={e => e.stopPropagation()} onPointerEnter={() => { over.current = true }} onPointerLeave={() => { over.current = false }}
      style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: C.bg }}>
      <div style={{
        position: 'absolute', top: 0, left: 0, width: Math.max(W, width / fit), height: H, transform: `scale(${fit})`, transformOrigin: '0 0',
        display: 'grid', gridTemplateColumns: `minmax(0, 1fr) ${asideW}px`, gridTemplateRows: 'auto auto minmax(0, 1fr)', color: C.text,
        fontFamily: 'system-ui, sans-serif', fontSize: 13,
      }}>
        {/* ── Header: bake ── */}
        <header style={{ gridColumn: '1 / 3', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', height: 43, boxSizing: 'border-box', borderBottom: `1px solid ${C.line}`, background: C.panel }}>
          <b style={{ fontSize: 14 }}>Look mixer</b>
          <span style={{ color: C.dim }}>{clips.length} shot{clips.length === 1 ? '' : 's'} · {styles.length} look{styles.length === 1 ? '' : 's'}</span>
          <LookSetups nodeId={nodeId} clips={clips} styles={styles} colourOf={colourOf} total={total} lenOf={lenOf} btn={btn} C={C} />
          {waiting.length > 0 && (
            <button data-look-mixer-undecided={waiting.length} style={{ ...btn, borderRadius: 13, border: `1px solid ${C.warn}`, color: C.warn, whiteSpace: 'nowrap' }}
              title={`Changed, and not decided yet what should happen to the change: ${waiting.map(c => c.label).join(', ')}. They bake as they show. Click to go to the next one`}
              onClick={() => { for (let n = 1; n <= clips.length; n++) { const k = (i + n) % clips.length; if (shotUndecided(shots, styles, clips[k].key)) { goTo(k); return } } }}>{waiting.length} edited, not decided</button>
          )}
          <span data-look-mixer-status style={{ marginLeft: 12, color: C.warn, fontSize: 12, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{bake?.text ?? renderLine}</span>
          {(bake && !/made/.test(bake.text)) || renderOpen(rv?.bake)
            ? <button data-look-mixer-stop style={btn} onClick={() => { if (renderOpen(rv?.bake)) void stopRender(nodeId, 'bake'); bakeStop.current = true; setBake(b => (b ? { ...b, stop: true } : b)) }}>Stop</button>
            : <>
                <button data-look-mixer-bake="selected" style={btn} title="Make the selected shots at full size, as a new deck below the mixer"
                  onClick={() => void runBake(clips.filter(c => selected.has(c.key)))}>Bake selected ({selected.size})</button>
                <button data-look-mixer-bake="all" style={btn} title="Make every shot at full size, as a new deck below the mixer"
                  onClick={() => void runBake(clips)}>Bake all</button>
                <button data-look-mixer-bake="film" style={btn} title="Make every shot at full size, then join them in order into one film with its sound, on a card beside the new deck"
                  onClick={() => void runBake(clips, true)}>Bake film</button>
              </>}
        </header>

        {/* ── Looks, the deck as a film, the shots ── */}
        <div style={{ gridColumn: '1 / 3', borderBottom: `1px solid ${C.line}`, background: C.panel, padding: '6px 12px 4px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6, minHeight: 26 }}>
            <span style={{ color: C.dim, fontSize: 11, letterSpacing: '.08em', marginRight: 4 }}>LOOKS</span>
            {styles.length === 0 && (
              <span data-look-mixer-no-looks style={{ color: C.dim }}>Dock a Style card with the deck (right-click a loop strip: Make a Style card).</span>
            )}
            <LookChips nodeId={nodeId} styles={styles} currentId={current?.id} selectedCount={selected.size} shotCount={clips.length} usedBy={usedBy} colourOf={colourOf}
              palette={LOOK_COLOURS} onGive={giveLook} onGiveAll={id => giveLookTo(nodeId, clips.map(c => c.key), id)} dragType={LOOK_DRAG} btn={btn} C={C}
              onSelect={id => {
                const of = clips.filter(c => styleFor(c)?.id === id), k = clips.findIndex(c => c.key === of[0]?.key)
                if (!of.length) return
                if (clip && styleFor(clip)?.id !== id) goTo(k, true)
                setSel(new Set(of.map(c => c.key)))
              }} />
          </div>
          <div style={{ display: 'flex', height: 16, borderRadius: 3, overflow: 'hidden', background: C.panel2, marginBottom: 6 }}>
            {clips.map((c, k) => (
              <div key={c.key} onClick={e => pick(k, e)} title={c.label} {...dropLook(c)} style={{
                width: `${(lenOf(c) / total) * 100}%`, cursor: 'pointer', boxSizing: 'border-box',
                background: colourOf(styleFor(c)), borderRight: `1px solid ${C.bg}`, ...(shotUndecided(shots, styles, c.key) ? { boxShadow: `inset 0 -4px 0 ${C.warn}` } : {}),
                outline: k === i ? '2px solid #fff' : selected.has(c.key) ? `2px solid ${C.sel}` : 'none', outlineOffset: -2,
              }} />
            ))}
          </div>
          <style>{`
            @keyframes lmx-rise { from { background-position: 0 160%; } to { background-position: 0 -80%; } }
            @keyframes lmx-wait { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
            @keyframes lmx-flash { 0% { opacity: 0.85; } 100% { opacity: 0; } }
          `}</style>
          <div data-look-mixer-tiles data-wheel-own="" className="lmx-scroll" onWheel={e => { e.stopPropagation(); if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY }} style={{ display: 'flex', gap: 4, overflowX: 'auto', paddingBottom: 4 }}>
            {clips.map((c, k) => (
              <Tile key={c.key} clip={c} on={k === i} picked={selected.has(c.key)} colour={colourOf(styleFor(c))}
                drop={dropLook(c)} changed={shotUndecided(shots, styles, c.key) ? 'open' : shotChanged(shots, styles, c.key) ? 'own' : ''} flag={flagOf(c)} note={shots[c.key]?.note} ready={drawnOf(c)} fill={fillOf(c)} onClick={e => pick(k, e)} />
            ))}
          </div>
        </div>

        {/* ── The picture and its transport ── */}
        <section style={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}>
          <div ref={stageRef} data-look-mixer-stage style={{ flex: 1, minHeight: 0, position: 'relative', background: '#0a0b0c', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', containerType: 'size', cursor: wipeOn ? 'ew-resize' : zoom ? 'grab' : 'default', touchAction: 'none' }}
            onPointerDown={e => {
              if (e.button !== 0 || (!wipeOn && !zoom)) return
              const stage = e.currentTarget
              stage.setPointerCapture(e.pointerId)
              const box = stage.querySelector<HTMLElement>('[data-look-mixer-picture]')
              const x0 = e.clientX, y0 = e.clientY, p0 = pan
              const go = (ev: PointerEvent) => {
                if (wipeOn && box) { const r = box.getBoundingClientRect(); setWipe(Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width)))); return }
                setPan({ x: p0.x + (ev.clientX - x0) / px, y: p0.y + (ev.clientY - y0) / px })
              }
              if (wipeOn) go(e.nativeEvent)
              const end = () => { stage.removeEventListener('pointermove', go); stage.removeEventListener('pointerup', end); stage.removeEventListener('pointercancel', end) }
              stage.addEventListener('pointermove', go)
              stage.addEventListener('pointerup', end)
              stage.addEventListener('pointercancel', end)
            }}>
            {shown && shown.width > 0 && (() => {
              const ar = shown.width / shown.height
              // Fit: as big as the stage takes. Zoomed: screen pixels per picture pixel (the full-size frame's).
              const fullW = (sharp && sharp.of === sharpOf ? sharp.canvas.width : shown.width * 2) / (window.devicePixelRatio || 1)
              const size: React.CSSProperties = zoom
                ? { width: (fullW * zoom) / px, height: (fullW * zoom) / px / ar, flexShrink: 0, transform: `translate(${pan.x}px, ${pan.y}px)` }
                : { width: `min(100cqw, ${ar * 100}cqh)`, height: `min(100cqh, ${100 / ar}cqw)` }
              const layer: React.CSSProperties = { position: 'absolute', inset: 0, width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', objectFit: 'fill' }
              return (
                <div data-look-mixer-picture={showB && !sameB ? 'B' : 'A'} style={{ position: 'relative', ...size }}>
                  <CanvasMirror source={shown} style={layer} />
                  {wipeOn && srcCanvas && <CanvasMirror source={srcCanvas} style={{ ...layer, clipPath: `inset(0 ${100 - wipe * 100}% 0 0)` }} />}
                  {wipeOn && <div data-look-mixer-wipe-line style={{ position: 'absolute', top: 0, bottom: 0, left: `${wipe * 100}%`, width: 0, borderLeft: '2px solid rgba(255,255,255,.9)', boxShadow: '0 0 0 1px rgba(0,0,0,.5)', pointerEvents: 'none' }} />}
                  {maskOn && maskCanvas && <MaskTint source={maskCanvas} onFound={setMaskFound} style={{ ...layer, mixBlendMode: 'screen', opacity: 0.7, pointerEvents: 'none' }} />}
                </div>
              )
            })()}
            {(showB || maskOn || wipeOn) && (
              <div data-look-mixer-view style={{ position: 'absolute', left: 10, bottom: 8, display: 'flex', gap: 6, fontSize: 12, fontFamily: 'ui-monospace, monospace', textShadow: '0 1px 2px #000', pointerEvents: 'none' }}>
                {showB && <span style={{ background: '#d5dde3', color: '#111', padding: '1px 6px', borderRadius: 3, textShadow: 'none' }}>B · {sameB ? 'same as A' : bStyle?.name ?? 'before your changes'}</span>}
                {wipeOn && <span style={{ color: C.text }}>◀ source | look ▶</span>}
                {maskOn && <span style={{ color: '#ff6b74' }}>{!maskItems ? 'this look has no Segment card: nothing is masked' : `mask: ${(seg && seg.kind === 'effect' && seg.text?.trim()) || 'nothing named'}${maskCanvas && maskFound ? '' : ' (finding it…)'}`}</span>}
              </div>
            )}
            {clip && (
              <div style={{ position: 'absolute', left: 10, top: 8, fontFamily: 'ui-monospace, monospace', fontSize: 12, textShadow: '0 1px 2px #000' }}>
                {clip.label}{current ? ` · ${current.name}` : ' · no look'}
              </div>
            )}
            {m?.note && (
              <div data-look-mixer-note style={{ position: 'absolute', right: 10, top: 8, fontSize: 12, color: C.dim, textShadow: '0 1px 2px #000' }}>{up && motionStale(curKey) ? `Showing the last version. ${m.note}` : m.note}</div>
            )}
            {m?.error && (
              <div style={{ position: 'absolute', left: 10, bottom: 8, fontSize: 12, color: C.warn, textShadow: '0 1px 2px #000' }}>{m.error}</div>
            )}
          </div>
          <div data-look-mixer-frames style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px 0', borderTop: `1px solid ${C.line}`, background: C.panel, fontVariantNumeric: 'tabular-nums' }}>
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
                  const to = Math.min(len - 1, Math.floor(at * len))
                  if (v.playing || motionHolds(curKey, to)) motionSeek(curKey, v.first + to)
                  else { setStillAt(curKey, at); motionRest(curKey) }
                }
                go(e.clientX)
                const move = (ev: PointerEvent) => go(ev.clientX)
                const up = () => { bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up) }
                bar.addEventListener('pointermove', move)
                bar.addEventListener('pointerup', up)
                bar.addEventListener('pointercancel', up)
              }}
              style={{ flex: 1, height: 22, background: C.panel2, borderRadius: 3, position: 'relative', overflow: 'hidden', cursor: m ? 'pointer' : 'default', touchAction: 'none' }}>
              {moving && inAt > 0 && <div data-look-mixer-out-of-range style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${(inAt / len) * 100}%`, background: 'repeating-linear-gradient(45deg, rgba(0,0,0,.55) 0 4px, rgba(0,0,0,.25) 4px 8px)', zIndex: 2, pointerEvents: 'none' }} />}
              {moving && outAt < len - 1 && <div data-look-mixer-out-of-range style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: `${((len - 1 - outAt) / len) * 100}%`, background: 'repeating-linear-gradient(45deg, rgba(0,0,0,.55) 0 4px, rgba(0,0,0,.25) 4px 8px)', zIndex: 2, pointerEvents: 'none' }} />}
              {m && <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${(drawnHere / len) * 100}%`, background: 'rgba(120,175,255,0.32)' }} />}
              {m && <div data-look-mixer-playhead style={{ position: 'absolute', top: 0, bottom: 0, left: `calc(${(len > 1 ? at / (len - 1) : 0) * 100}% - ${len > 1 ? (at / (len - 1)) * 3 : 0}px)`, width: 3, background: '#fff', boxShadow: '0 0 0 1px rgba(0,0,0,.6)', zIndex: 3, pointerEvents: 'none' }} />}
            </div>
            <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, width: 96, textAlign: 'right' }}>{m && clip && moves(clip) ? `${at + 1} / ${len}` : 'still'}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', background: C.panel, fontVariantNumeric: 'tabular-nums' }}>
            <button style={btn} onClick={() => goTo(Math.max(0, i - 1))} title="The shot before (Up)">▲ shot</button>
            <button data-look-mixer-first style={btn} disabled={!moving} onClick={() => frameTo(inAt)} title="The shot's first frame, or its in point (Home)">|◀</button>
            <button data-look-mixer-step="back" style={btn} disabled={!moving} onClick={() => frameTo(at - 1)} title="Step back a frame (Left)">◀|</button>
            <button data-look-mixer-play={playing ? 'on' : 'off'} style={{ ...lit(playing), width: 64, justifyContent: 'center' }} onClick={() => setPlaying(p => !p)} title="Play or pause (Space)">{playing ? 'Pause' : 'Play'}</button>
            <button data-look-mixer-step="on" style={btn} disabled={!moving} onClick={() => frameTo(at + 1)} title="Step on a frame (Right)">|▶</button>
            <button data-look-mixer-last style={btn} disabled={!moving} onClick={() => frameTo(outAt)} title="The shot's last frame, or its out point (End)">▶|</button>
            <button style={btn} onClick={() => goTo(Math.min(clips.length - 1, i + 1))} title="The shot after (Down)">shot ▼</button>
            <span style={{ flex: 1 }} />
            <button data-look-mixer-draw style={lit(!!m?.drawAll)} disabled={!m}
              title="Draw every frame of the selected shots through their looks, in the background, so they play smoothly"
              onClick={() => drawShots(clips.filter(c => selected.has(c.key)), !m?.drawAll)}>{m && drawnHere >= len ? 'Drawn' : 'Draw'}</button>
            <button data-look-mixer-draw-all style={lit(drawingAll || (movers.length > 0 && readyCount >= movers.length))} disabled={!movers.length}
              title={`Draw every shot through its look ahead of time, so each plays at once and its mixing dials are live. ${viaRenderer ? 'The drawing is done by a renderer of its own, two shots at a time: VidBars can be closed meanwhile, a stuck shot is set aside and tried again, and it goes on from where it stopped. ' : ''}A shot takes many minutes the first time; what is drawn is kept. ${readyCount} of ${movers.length} shots are ready. Click again to stop`}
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
            <button data-look-mixer-play-selection style={{ ...lit(selPlay), marginLeft: 8 }} onClick={playSelection}
              title="Play every selected shot in a row, each with its own look, looping (P). Select shots with Ctrl-click (add or take away) or Shift-click (a run)">Play selection{sel.size > 1 ? ` (${sel.size})` : ''}</button>
          </div>
          <div data-look-mixer-looking style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px 6px', background: C.panel, fontSize: 12, flexWrap: 'wrap' }}>
            <button data-look-mixer-ab={showB ? 'B' : 'A'} style={showB ? { ...btn, background: '#d5dde3', border: '1px solid #d5dde3', color: '#111' } : btn} onClick={() => setShowB(v => !v)}
              title="Compare with look B: tap B to switch, hold B to peek">{showB ? 'B' : 'A'} / {showB ? 'A' : 'B'}</button>
            <select data-look-mixer-look-b value={lookB} onChange={e => setLookB(e.target.value)} title="Look B: what A/B compares this shot with"
              style={{ background: C.panel2, color: C.text, border: `1px solid ${C.line}`, borderRadius: 3, fontSize: 12, height: 26, maxWidth: 170 }}>
              <option value="">this shot before your changes</option>
              {styles.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
            {showB && sameB && <span style={{ color: C.dim }}>same as A</span>}
            <button data-look-mixer-wipe={wipeOn ? 'on' : 'off'} style={{ ...lit(wipeOn), marginLeft: 8 }} onClick={() => setWipeOn(v => !v)} title="Before and after: the source on the left (W). Drag on the picture to move the line">Wipe</button>
            <button data-look-mixer-mask-view={maskOn ? 'on' : 'off'} style={lit(maskOn)} onClick={() => setMaskOn(v => !v)} title="Show in red what this shot's Segment card found: what the look draws as the figure (M). Change what it looks for under Segment, on the right">Mask</button>
            <select data-look-mixer-zoom value={String(zoom)} onChange={e => setZoom(Number(e.target.value))} title="Zoom (Z). 100%: one picture pixel per screen pixel; paused on a drawn frame it is made again at full size. Drag the picture to look around"
              style={{ background: C.panel2, color: C.text, border: `1px solid ${C.line}`, borderRadius: 3, fontSize: 12, height: 26, marginLeft: 8 }}>
              <option value="0">fit</option><option value="1">100%</option><option value="2">200%</option>
            </select>
            <span style={{ marginLeft: 8, color: C.dim }}>flag</span>
            {FLAGS.map(f => (
              <button key={f} data-look-mixer-flag={f} onClick={() => setFlag(clip && flagOf(clip) === f ? null : f)} title={`Flag ${selected.size > 1 ? `the ${selected.size} selected shots` : 'this shot'} ${f} (F goes round red, amber, blue, off)`}
                style={{ ...btn, width: 24, padding: 0, justifyContent: 'center', borderColor: clip && flagOf(clip) === f ? FLAG_COLOUR[f] : C.line }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: FLAG_COLOUR[f] }} /></button>
            ))}
            <FlagNote key={clip?.key} value={(clip && shots[clip.key]?.note) ?? ''} flagged={!!(clip && flagOf(clip))} onCommit={setNote} />
            <button style={{ ...btn, padding: '0 7px' }} disabled={!anyFlag} onClick={() => toFlag(-1)} title="The flagged shot before">‹</button>
            <button style={{ ...btn, padding: '0 7px' }} disabled={!anyFlag} onClick={() => toFlag(1)} title="The next flagged shot">›</button>
          </div>
        </section>

        {/* ── The side panel: the shot's look and its settings ── */}
        <div style={{ position: 'relative', minWidth: 0, minHeight: 0, background: C.panel }}>
        <div data-look-mixer-divider title="Drag: a wider or narrower panel. Double-click: its own width again" onDoubleClick={() => keepPanelW(null)}
          onPointerDown={e => {
            if (e.button !== 0) return
            const el = e.currentTarget, x0 = e.clientX, k = el.parentElement!.getBoundingClientRect().width / asideW
            let moved = false
            el.setPointerCapture(e.pointerId)
            const go = (ev: PointerEvent) => { if (!moved && Math.abs(ev.clientX - x0) < 3) return; moved = true; keepPanelW(Math.max(ASIDE_MIN, Math.min(W - STAGE_MIN, asideW - (ev.clientX - x0) / k))) }
            const end = () => { el.removeEventListener('pointermove', go); el.removeEventListener('pointerup', end); el.removeEventListener('pointercancel', end) }
            el.addEventListener('pointermove', go); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end)
          }}
          style={{ position: 'absolute', left: -4, top: 0, bottom: 0, width: 9, cursor: 'ew-resize', zIndex: 2, touchAction: 'none' }} />
        {/* The tool's own edge (dragged to reshape it) and corner grip lie over its last few screen pixels: the scroll bar stands clear of both. */}
        <aside data-look-mixer-panel data-wheel-own="" data-columns={columns} className="lmx-scroll" onWheel={e => e.stopPropagation()}
          style={{ ['--lmx-corner' as string]: `${gripU}px`, position: 'absolute', inset: 0, right: edgeU, borderLeft: `1px solid ${C.line}`, background: C.panel, overflowY: 'auto', padding: '4px 12px' }}>
        <div style={{ columnCount: columns, columnGap: 20 }}>
          <div style={{ color: C.dim, fontSize: 11, letterSpacing: '.08em' }}>
            {selected.size > 1 ? <>CHANGES GO TO <b style={{ color: C.sel, letterSpacing: 0 }}>{selected.size} SHOTS</b></> : <>SHOT <b style={{ color: C.text, letterSpacing: 0 }}>{clip?.label}</b></>}
          </div>
          <div data-look-mixer-state={undecided ? 'edited' : changedNow ? 'own' : 'look'} style={{ margin: '8px 0 6px', padding: 8, border: `1px solid ${undecided ? C.warn : C.line}`, borderRadius: 4, display: 'flex', alignItems: 'center', gap: 8 }}>
            <i style={{ width: 10, height: 10, borderRadius: 2, background: colourOf(current), display: 'inline-block' }} />
            <b>{current?.name ?? 'no look'}</b>
            {changedNow && <span style={{ color: undecided ? C.warn : C.sel }}>· {undecided ? 'edited' : 'own settings'}</span>}
          </div>
          {(() => {
            const many = same.length > 1, who = many ? `these ${same.length} shots` : 'this shot', rest = clips.filter(c => styleFor(c)?.id === current?.id && !same.includes(c.key))
            const own = rest.filter(c => shotChanged(shots, styles, c.key)).length, name = current?.name ?? 'the look'
            const choices: { id: string; text: string; off: boolean; why: string; go: () => void }[] = [
              { id: 'update', text: `Update ${name}`, off: !changedNow, go: saveToStyle,
                why: changedNow ? `Puts the change into ${name} itself: ${rest.length ? `${rest.length} other shot${rest.length === 1 ? '' : 's'} wearing it change too${own ? `, ${own} of them under their own settings` : ''}` : 'no other shot wears it here'}` : `Nothing to put into ${name} yet: move a slider first` },
              { id: 'new', text: many ? `Save as a new look… (${same.length})` : 'Save as a new look…', off: !look, why: `A Style card of its own, docked beside ${name}, and ${who} wear${many ? '' : 's'} it. ${name} stays as it is`,
                go: () => { const taken = new Set(styles.map(g => g.name)); let n = 2; while (taken.has(`${name} ${n}`)) n++; setNaming(`${name} ${n}`) } },
              { id: 'keep', text: many ? `Keep for these ${same.length} only` : 'Keep for this shot only', off: !undecided, go: () => { keepForShots(nodeId, same); tell(`Kept for ${who} only`) },
                why: undecided ? `Only ${who} keep${many ? '' : 's'} these settings. ${name} and every other shot stay as they are` : changedNow ? 'It keeps its own settings already' : 'No change to keep: move a slider first' },
              { id: 'discard', text: changedNow && !undecided ? `Back to ${name}` : many ? `Discard changes (${same.length})` : 'Discard changes', off: !changedNow, go: () => { clearShots(nodeId, same); tell(`Back to ${name}`) },
                why: changedNow ? `Back to ${name} as it is saved. Undo brings the change back` : 'No changes to discard' },
            ]
            const line = hint || (said && said.of === clip?.key && !undecided ? said.text : undecided ? `Changed from ${name}. Choose what happens to the change` : changedNow ? `Its own settings, based on ${name}` : 'Move a slider to change this shot, then choose what happens to the change')
            return (
              <div data-look-mixer-choices style={{ marginBottom: 10, breakInside: 'avoid' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  {choices.map(x => (
                    <div key={x.id} onPointerEnter={() => setHint(x.why)} onPointerLeave={() => setHint('')}>
                      <button data-look-mixer-choice={x.id} disabled={x.off} onClick={() => { setHint(''); x.go() }}
                        style={{ ...btn, width: '100%', justifyContent: 'center', padding: '0 6px', fontSize: 12, opacity: x.off ? 0.4 : 1, cursor: x.off ? 'default' : 'pointer' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.text}</span></button>
                    </div>
                  ))}
                </div>
                {naming !== null && (
                  <form data-look-mixer-new-name onSubmit={e => { e.preventDefault(); saveAsNew(naming) }} style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                    <input autoFocus value={naming} onFocus={e => e.target.select()} onChange={e => setNaming(e.target.value)} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setNaming(null) }}
                      style={{ flex: 1, minWidth: 0, height: 24, background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 4, padding: '0 6px', fontFamily: 'inherit', fontSize: 13 }} />
                    <button type="submit" style={btn}>Save</button>
                    <button type="button" style={btn} onClick={() => setNaming(null)}>×</button>
                  </form>
                )}
                <div data-look-mixer-line style={{ color: undecided && !hint ? C.warn : C.dim, fontSize: 12, lineHeight: '16px', height: 48, overflow: 'hidden', marginTop: 6 }}>{line}</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button style={{ ...btn, fontSize: 12 }} title="Select every shot, so changes go to all of them" onClick={() => setSel(new Set(clips.map(c => c.key)))}>All shots</button>
                  {others.length > 0 && clip && (
                    <button data-look-mixer-copy style={{ ...btn, fontSize: 12 }} title={`The ${others.length} other selected shots get exactly this shot's look and settings`}
                      onClick={() => { copyShotTo(nodeId, clip.key, others.map(c => c.key), styles); tell(`Copied to ${others.length} other shot${others.length === 1 ? '' : 's'}`) }}>{changedNow ? 'Copy this change' : 'Give this look'} to the {others.length} other{others.length === 1 ? '' : 's'}</button>
                  )}
                </div>
              </div>
            )
          })()}
          {!look && <div style={{ color: C.dim }}>No look on this shot yet.</div>}
          {ownDrawing.length > 0 && <div data-look-mixer-own-drawing title="Set on this shot before. Discard changes puts the look's own back" style={{ color: C.dim, fontSize: 12, marginBottom: 6 }}>Drawn its own way here: {ownDrawing.join(', ')}</div>}
          {found !== null && found < 0.95 && (
            <div data-look-mixer-no-figure style={{ color: C.warn, fontSize: 12, lineHeight: '16px', marginBottom: 6, breakInside: 'avoid' }}>
              {found === 0 ? `No figure was found in this shot${figureName ? ` (it looks for "${figureName}")` : ''}. The figure settings have nothing to change here.` : `The figure was found in about ${Math.max(1, Math.round(found * 100))}% of this shot. The figure settings change nothing in the rest.`}
            </div>
          )}
          {groups.out.map(g => (
            <div key={g.title} data-look-mixer-effect={g.title} style={{ marginBottom: 4 }}>
              <div style={{ color: '#9fc3dc', fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase', padding: '4px 0 2px', lineHeight: '16px', breakAfter: 'avoid' }}>{g.title}{g.hint && <span style={{ color: C.dim, textTransform: 'none', letterSpacing: 0 }}> · {g.hint}</span>}</div>
              {g.items.map(({ r, p }) => {
                const vals = effectParams(r.effect, r.params)
                const line = { p, v: vals[p.key], changed: tweaked(r.id, p.key), onStart: checkpoint, onReset: () => resetParam(r.id, p.key), idle: r.off ? 'off in this look' : idleWhy(r.effect, p.key, rows) }
                return p.colour
                  // An ink colour is seen only where the ink does not take the colour under it: picking one turns that off.
                  ? <Swatch key={`${r.id}|${p.key}`} {...line} onChange={v => { setShowB(false); setShotTweak(nodeId, selected, r.id, { params: p.key === 'ink_colour' && vals.tint > 0 ? { ink_colour: v, tint: 0 } : { [p.key]: v } }) }} />
                  : <Slider key={`${r.id}|${p.key}`} {...line} onChange={v => setTweak(r.id, { key: p.key, v })} />
              })}
              {(g.title === 'Foreground' || (g.title === 'Background' && !fore)) && <ForeRow words={fore ?? ''} onSave={w => { checkpoint(); setFore(nodeId, w) }} />}
              {g.title === 'Outline colour' && <CastRows cast={cast ?? []} picked={g.items.some(({ r, p }) => p.key === 'pencil_colour' && effectParams(r.effect, r.params)[p.key] !== p.default)}
                onUse={() => { const x = g.items.find(({ p }) => p.key === 'pencil_colour'); if (x) { checkpoint(); setShotTweak(nodeId, selected, x.r.id, { params: { pencil_colour: x.p.default } }) } }} onStart={checkpoint} onChange={c => { setShowB(false); setCast(nodeId, c) }} />}
            </div>
          ))}
          {rows.map(r => {
            const def = EFFECTS[knownKind(r.effect)]
            const vals = effectParams(def.kind, r.params)
            // Only what changes the picture at once (Brian 2026-12-15): how a layer is DRAWN belongs to the look, set
            // on its loop strip. (Depth only guides a hatch's drawing.)
            const dials = restOf(r)
            if (!dials.length) return null
            return (
              <div key={r.id} data-look-mixer-effect={def.label} style={{ marginBottom: 4, marginLeft: r.depth * 10, opacity: r.off ? 0.45 : 1 }}>
                <div style={{ color: def.color, fontSize: 11, letterSpacing: '.08em', textTransform: 'uppercase', padding: '4px 0 2px', lineHeight: '16px', breakAfter: 'avoid' }}>{def.glyph} {def.label}{r.off ? ' (off)' : ''}</div>
                {dials.map(p => (
                  <Slider key={p.key} p={p} v={vals[p.key]} changed={tweaked(r.id, p.key)} idle={r.off ? '' : idleWhy(def.kind, p.key, rows)}
                    onStart={checkpoint}
                    onChange={v => setTweak(r.id, { key: p.key, v })}
                    onReset={() => resetParam(r.id, p.key)} />
                ))}
              </div>
            )
          })}
        </div>
        </aside>
        </div>
      </div>
    </div>
  )
}

const EMPTY: Shots = {}
const LOOK_DRAG = 'text/x-vidbars-look'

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

/** Why a mix slider has nothing to mix in this look, or ''. */
const idleWhy = (kind: string, key: string, rows: { effect: string; off?: boolean }[]): string => {
  const need = kind === 'linemix' ? 'filmline' : kind !== 'shademix' ? '' : key.startsWith('hatch') ? 'formhatch' : key.startsWith('bg') ? 'bghatch' : key === 'stipple' ? 'stipple' : key === 'halftone' ? 'halftoneshade' : ''
  return need && !rows.some(r => r.effect === need && !r.off) ? `no ${EFFECTS[knownKind(need as never)].label} in this look` : ''
}

/** The film's characters: each one's pencil outline in a colour of their own, in every shot and every look. Their name
 *  opens how they are found. */
const CastRows: React.FC<{ cast: CastMember[]; /** A pencil colour is picked here: it is used in place of theirs. */ picked: boolean; /** Put the picked one away. */ onUse: () => void; onStart: () => void; onChange: (c: CastMember[]) => void }> = ({ cast, picked, onUse, onStart, onChange }) => {
  const [open, setOpen] = useState<string | null>(null)
  const [draft, setDraft] = useState({ name: '', words: '' })
  const field: React.CSSProperties = { width: '100%', height: 22, boxSizing: 'border-box', background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 3, padding: '0 6px', fontFamily: 'inherit', fontSize: 12 }
  const toggle = (c: CastMember | null) => { const id = c?.id ?? 'new'; if (open === id) { setOpen(null); return } setOpen(id); setDraft({ name: c?.name ?? '', words: c?.words ?? '' }) }
  const keep = () => {
    const name = draft.name.trim(), words = draft.words.trim()
    if (!name || !words) return
    onStart()
    onChange(open === 'new' ? [...cast, { id: `cast-${Date.now().toString(36)}`, name, words, colour: 0xc8402a }] : cast.map(c => (c.id === open ? { ...c, name, words } : c)))
    setOpen(null)
  }
  const form = (c: CastMember | null) => (
    <form onSubmit={e => { e.preventDefault(); keep() }} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setOpen(null) }} style={{ display: 'grid', gap: 4, padding: '2px 0 6px', breakInside: 'avoid' }}>
      <input autoFocus placeholder="Name" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} style={field} />
      <input placeholder="How to find them: red mask" value={draft.words} onChange={e => setDraft({ ...draft, words: e.target.value })} style={field} />
      <span style={{ display: 'flex', gap: 6 }}>
        <button type="submit" style={{ ...btn, fontSize: 12 }}>Save</button>
        {c && <button type="button" style={{ ...btn, fontSize: 12 }} onClick={() => { onStart(); onChange(cast.filter(x => x.id !== c.id)); setOpen(null) }}>Remove</button>}
      </span>
    </form>
  )
  return (
    <div data-look-mixer-cast>
      {picked && cast.length > 0 && <div style={{ color: C.dim, fontSize: 11, lineHeight: '14px', breakInside: 'avoid' }}>The Pencil colour above was picked for this look or shot, so it is used. <span data-look-mixer-cast-use onClick={onUse} style={{ color: C.sel, cursor: 'pointer' }}>Use the characters' own</span></div>}
      {cast.map(c => (
        <div key={c.id} style={{ breakInside: 'avoid' }}>
          <div data-look-mixer-param={c.name} style={{ display: 'grid', gridTemplateColumns: '112px minmax(0, 1fr) 14px', gap: '0 6px', alignItems: 'center', minHeight: 24, fontSize: 12 }}>
            <span onClick={() => toggle(c)} title={`Found as "${c.words}". Click to change`} style={{ cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.name}</span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="color" value={`#${hexOf(c.colour)}`} onPointerDown={onStart} onChange={e => onChange(cast.map(x => (x.id === c.id ? { ...x, colour: parseInt(e.target.value.slice(1), 16) } : x)))}
                style={{ width: 56, height: 20, padding: 0, border: `1px solid ${C.line}`, borderRadius: 3, background: 'none', cursor: 'pointer' }} />
              <span style={{ color: C.dim }}>{picked ? 'not used here' : 'every shot'}</span>
            </span>
            <span />
          </div>
          {open === c.id && form(c)}
        </div>
      ))}
      {open === 'new' ? form(null) : cast.length < CAST_MOST && (
        <button data-look-mixer-cast-add title="Give a character an outline colour of their own, in every shot" onClick={() => toggle(null)} style={{ ...btn, fontSize: 12, margin: '2px 0 4px' }}>+ Character colour</button>
      )}
    </div>
  )
}

/** What stands right in front of the camera and is shaded apart from the background: how it is found. */
const ForeRow: React.FC<{ words: string; onSave: (w: string) => void }> = ({ words, onSave }) => {
  const [draft, setDraft] = useState<string | null>(null)
  if (draft === null) return (
    <button data-look-mixer-fore title="Big things at the picture's edge, in front of the characters: shaded apart from the rest of the background" onClick={() => setDraft(words)} style={{ ...btn, fontSize: 12, margin: '2px 0 4px' }}>{words ? `In front: ${words}` : '+ Foreground'}</button>
  )
  return (
    <form onSubmit={e => { e.preventDefault(); onSave(draft); setDraft(null) }} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setDraft(null) }} style={{ display: 'flex', gap: 6, padding: '2px 0 6px', breakInside: 'avoid' }}>
      <input autoFocus placeholder="What is in front: huge boulder" value={draft} onChange={e => setDraft(e.target.value)} style={{ flex: 1, minWidth: 0, height: 22, background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 3, padding: '0 6px', fontFamily: 'inherit', fontSize: 12 }} />
      <button type="submit" style={{ ...btn, fontSize: 12 }}>Save</button>
    </form>
  )
}

/** A colour setting: a swatch that opens the colour picker. */
const Swatch: React.FC<{ p: ParamDef; v: number; changed: boolean; idle: string; onStart: () => void; onChange: (v: number) => void; onReset: () => void }> = ({ p, v, changed, idle, onStart, onChange, onReset }) => (
  <div data-look-mixer-param={p.label} style={{ display: 'grid', gridTemplateColumns: '112px minmax(0, 1fr) 14px', gap: '0 6px', alignItems: 'center', minHeight: 24, breakInside: 'avoid', fontSize: 12, opacity: idle ? 0.5 : 1 }}>
    <span onDoubleClick={onReset} title="Double-click: back to the look's own colour" style={{ color: changed ? C.sel : C.text, userSelect: 'none', whiteSpace: 'nowrap' }}>{p.label}</span>
    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <input type="color" value={`#${hexOf(v)}`} onPointerDown={onStart} onChange={e => onChange(parseInt(e.target.value.slice(1), 16))}
        style={{ width: 56, height: 20, padding: 0, border: `1px solid ${C.line}`, borderRadius: 3, background: 'none', cursor: 'pointer' }} />
      <span style={{ color: C.dim, fontFamily: 'ui-monospace, monospace' }}>{v === p.default ? 'as drawn' : `#${hexOf(v)}`}</span>
    </span>
    <span title="Back to the look's own colour" onClick={onReset} style={{ cursor: 'pointer', color: changed ? C.text : C.line }}>↺</span>
    {idle && <span style={{ gridColumn: '1 / 4', color: C.warn, fontSize: 11, lineHeight: '14px' }}>{idle}</span>}
  </div>
)

const Slider: React.FC<{ p: ParamDef; v: number; changed: boolean; idle: string; onStart: () => void; onChange: (v: number) => void; onReset: () => void }> = ({ p, v, changed, idle, onStart, onChange, onReset }) => {
  const [typed, setTyped] = useState<string | null>(null)
  const shown = v.toFixed(p.step >= 1 ? 0 : 2)
  const commit = () => {
    const n = typed === null || !typed.trim() ? NaN : Number(typed)
    setTyped(null)
    if (!isFinite(n)) return
    const to = Math.max(p.min, Math.min(p.max, n))
    if (to !== v) { onStart(); onChange(to) }
  }
  return (
    <div data-look-mixer-param={p.label} style={{ display: 'grid', gridTemplateColumns: `112px minmax(0, 1fr) ${p.names ? 78 : 46}px 14px`, gap: '0 6px', alignItems: 'center', minHeight: 24, breakInside: 'avoid', fontSize: 12, opacity: idle ? 0.5 : 1 }}>
      <span onDoubleClick={onReset} title="Double-click: back to the look's own value" style={{ color: changed ? C.sel : C.text, userSelect: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.label}</span>
      {/* Let go, the keys are the player's again: arrows step frames, Ctrl+Z undoes. */}
      <input type="range" min={p.min} max={p.max} step={p.step} value={v}
        onPointerDown={onStart}
        onPointerUp={e => { const el = e.currentTarget; window.setTimeout(() => el.blur(), 0) }}
        onChange={e => onChange(Number(e.target.value))} style={{ accentColor: C.accent, width: '100%', margin: 0 }} />
      {p.names ? (
        <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, textAlign: 'right', overflow: 'hidden', whiteSpace: 'nowrap' }}>{p.names[Math.round((v - p.min) / p.step)] ?? v}</span>
      ) : (
        <input data-look-mixer-value type="text" inputMode="decimal" value={typed ?? shown} title={`Type a value, ${p.min} to ${p.max}`}
          onFocus={e => { setTyped(shown); e.target.select() }}
          // (The click that came in selects it all; a click after that sets the cursor.)
          onMouseDown={e => { const el = e.currentTarget; if (document.activeElement !== el) { e.preventDefault(); el.focus() } }}
          onChange={e => setTyped(e.target.value)} onBlur={commit}
          onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setTyped(''); const el = e.currentTarget; window.setTimeout(() => el.blur(), 0) } }}
          style={{ width: '100%', boxSizing: 'border-box', background: 'transparent', border: `1px solid ${typed === null ? 'transparent' : C.line}`, borderRadius: 3, color: C.text, fontFamily: 'ui-monospace, monospace', fontSize: 12, textAlign: 'right', padding: '0 2px' }} />
      )}
      <span title="Back to the look's own value" onClick={onReset} style={{ cursor: 'pointer', color: changed ? C.text : C.line }}>↺</span>
      {idle && <span style={{ gridColumn: '1 / 5', color: C.warn, fontSize: 11, lineHeight: '14px' }}>{idle}</span>}
    </div>
  )
}

/** What to come back to on a flagged shot. Written on Enter or on leaving the box; Escape leaves it as it was. */
const FlagNote: React.FC<{ value: string; flagged: boolean; onCommit: (t: string) => void }> = ({ value, flagged, onCommit }) => {
  const [t, setT] = useState<string | null>(null)
  return (
    <input data-look-mixer-flag-note value={t ?? value} placeholder={flagged ? 'a note: what to come back to' : 'a note: flags the shot blue'}
      onChange={e => setT(e.target.value)} onBlur={() => { if (t !== null) onCommit(t); setT(null) }}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setT(null); const el = e.currentTarget; window.setTimeout(() => el.blur(), 0) } }}
      style={{ width: 170, height: 24, boxSizing: 'border-box', background: C.panel2, color: C.text, border: `1px solid ${C.line}`, borderRadius: 3, fontFamily: 'inherit', fontSize: 12, padding: '0 6px' }} />
  )
}

const Tile: React.FC<{ clip: DockedClip; on: boolean; picked: boolean; colour: string; changed: '' | 'own' | 'open'; note?: string; drop: object; flag?: string; ready: { drawn: number; of: number; error?: string } | null; fill: { fill: number; state: 'idle' | 'queued' | 'drawing' | 'done' | 'error' }; onClick: (e: React.MouseEvent) => void }> = ({ clip, on, picked, colour, changed, note, drop, flag, ready, fill, onClick }) => {
  const full = !!ready && ready.of > 0 && ready.drawn >= ready.of
  const src = useResolvedMedia(clip.poster ?? (clip.kind === 'image' ? clip.url : null))
  return (
    <div data-look-mixer-shot={clip.label} onClick={onClick} {...drop} title={`${clip.label}${note ? `\nFlag: ${note}` : ''}\nClick: this shot · Shift: a run of shots · Ctrl: add or take away`} style={{
      width: 120, flexShrink: 0, cursor: 'pointer', borderRadius: 4, overflow: 'hidden', boxSizing: 'border-box',
      border: `2px solid ${on ? '#fff' : picked ? C.sel : 'transparent'}`, background: C.panel2,
    }}>
      {/* The thumbnail fills from the bottom as the shot is drawn: dim and
          grey below the line it has not reached, lit above nothing. A shot
          never asked to draw (idle, nothing drawn) is shown plain. */}
      <div data-look-mixer-fill={fill.state} style={{ height: 62, position: 'relative', overflow: 'hidden', background: '#2a2c38' }}>
        {flag && <div data-look-mixer-flagged={flag} style={{ position: 'absolute', left: 0, bottom: 0, width: 0, height: 0, zIndex: 5, borderLeft: `20px solid ${FLAG_COLOUR[flag] ?? '#fff'}`, borderTop: '20px solid transparent', filter: 'drop-shadow(1.5px -1.5px 0 rgba(0,0,0,.9))' }} />}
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
        {changed && <span data-look-mixer-changed={changed} title={changed === 'open' ? 'Changed, not decided yet what should happen to the change' : 'This shot has its own settings'} style={{ color: changed === 'open' ? C.warn : C.sel }}>●</span>}
        {ready?.error ? <span data-look-mixer-ready="error" title={`Could not draw: ${ready.error}`} style={{ color: C.warn }}>!</span>
          : full ? <span data-look-mixer-ready="yes" title="Drawn: plays at once" style={{ color: '#7fd18c' }}>✓</span>
          : ready && ready.drawn > 0 ? <span data-look-mixer-ready="part" title={`${ready.drawn} of ${ready.of} frames drawn`} style={{ color: C.dim, fontFamily: 'ui-monospace, monospace' }}>{Math.floor((ready.drawn / Math.max(1, ready.of)) * 100)}%</span> : null}
        <span style={{ color: C.dim, fontFamily: 'ui-monospace, monospace' }}>{clip.gif ? 'GIF' : clip.kind === 'video' ? 'vid' : 'pic'}</span>
      </div>
      <div style={{ height: 4, background: colour }} />
    </div>
  )
}
