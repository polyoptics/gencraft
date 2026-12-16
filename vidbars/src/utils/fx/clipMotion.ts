// clipMotion.ts — a strip seen MOVING: its clip (a video or a GIF) played
// through its effects, frame after frame.
//
// Every look has a slow half (the drawing tools: depth, masks, outlines,
// hatching, drawn by the worker a chunk of frames at a time) and a fast half
// (the sliders: the strip's GPU effects laid over those drawings). Playing
// draws ahead of the playhead and keeps each finished frame, small, for this
// session; once a stretch is drawn it plays at the clip's own rate, and the
// next time round it costs nothing. "Draw all" goes on past the playhead
// until the whole clip is drawn, in the background, while you work.
//
// A slider moved while it plays: the frames already drawn go on showing
// until each is drawn again with the new value, right ahead of the
// playhead, so the change streams in instead of stopping the picture. A
// slow card's dial moved makes the worker draw its chunk again; the rest is
// compositing.
//
// The drawings are asked for at the size a Run asks for (RUN_DRAW_SIDE), so
// the worker keeps one set: a Run after the clip was drawn here only lays
// the effects over it again, at full size.
//
// One engine per key: 'rail:<id>' for a loop strip, 'mix:<node>' for the
// look mixer. Whoever shows it registers `onFrame` and gets a fresh canvas
// for every frame shown. Transient: nothing here is saved.

import { create } from 'zustand'
import { drawingsFor, forgetImage, runChain, warmChain, type ChainItem } from './chain'
import { clipChunkError, setClipChunk, stripNeedsAux } from './aiEffects'
import { clipChunks, openClip, type ClipChunkPlan, type OpenClip } from './clipSource'
import { clipLane, clipLaneWaiting } from './clipRun'
import { diskFileUrl } from '../diskUrl'
import { clipDrawSide, heldRequests, keptFiles } from './aiEffects'
import { drawAheadOne, heldDraw, heldHas, heldLacks, heldSide, heldStale, holdFine, holdFrame, setOnCast, stackOnce, type HoldOf } from './heldFrames'

/** The long edge a played frame is composited at. */
export const MOTION_SIDE = 960
/** What the drawing tools are asked to draw at: a Run's own size (railRun
 *  RUN_SIDE), so what is drawn here is what a Run finds kept. */
const RUN_DRAW_SIDE = 8192
/** The look mixer's shots are drawn at the size the film look was made at
 *  (the original tool drew and mastered at 1280 x 720), not at the clip's
 *  full size: its picture is MOTION_SIDE wide, and a 1920 drawing costs over
 *  twice the time per step for detail the mixer cannot show. The bake at the
 *  end draws at full size. A loop strip's own play stays at full size, so
 *  its Run uses the same drawings. (Measured 2026-12-14: a 104-frame chunk
 *  through the film look, about 30 minutes at 1920.) */
const MIX_DRAW_SIDE = 1280
/** Frames kept per engine (small JPEGs): a minute or so of film. */
const KEEP_FRAMES = 1800

export interface MotionView {
  /** Frames of the clip that play: first..end-1 (whole-file numbers). */
  first: number
  end: number
  fps: number
  /** The frame on show. */
  frame: number
  playing: boolean
  /** Draw every frame, not only those ahead of the playhead. */
  drawAll: boolean
  /** Frames drawn with the strip as it is now. */
  drawn: number
  /** What it is doing, when it takes a while ('Drawing frames 1–120…'). */
  note?: string
  error?: string
  /** It has shown a frame of its own (the poster preview steps aside). */
  engaged: boolean
  /** The part that plays, in frames from the clip's first: lo..hi-1 (an in
   *  and out point; a neighbour shot's handle). Unset: the whole clip. */
  lo?: number
  hi?: number
}

export const useClipMotion = create<{ byKey: Record<string, MotionView> }>(() => ({ byKey: {} }))

function patch(key: string, p: Partial<MotionView>) {
  useClipMotion.setState(s => {
    const cur = s.byKey[key]
    if (!cur) return s
    const next = { ...cur, ...p }
    if ((Object.keys(p) as (keyof MotionView)[]).every(k => cur[k] === next[k])) return s
    return { byKey: { ...s.byKey, [key]: next } }
  })
}

type Source = Extract<ChainItem, { kind: 'source' }>

// ── Drawn frames kept on disk (IndexedDB), so a reload, or the app closed
// and opened again, does not put every shot together again: by engine key,
// the strip they were drawn with, and frame. One strip's frames are kept per
// engine: once a changed strip has a few frames of its own, the old ones go.
// Kept as JPEG data urls (blobs read back from storage are not readable in
// this runtime: CLAUDE.md invariant 6). ──
const DISK_AFTER = 4
export const hashOf = (t: string): string => {
  let a = 0xdeadbeef ^ t.length, b = 0x41c6ce57 ^ t.length
  for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677) }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (b >>> 0).toString(36) + (a >>> 0).toString(36) + t.length.toString(36)
}
/** How long a slider that needs new drawings must rest before they are asked for. */
const SETTLE_MS = 700
const READ_BACK = 600
const readBack = new Map<string, string>()
let diskDb: Promise<IDBDatabase | null> | null = null
function disk(): Promise<IDBDatabase | null> {
  diskDb ??= new Promise(resolve => {
    try {
      const rq = indexedDB.open('vidbars-motion-frames-2', 1)
      rq.onupgradeneeded = () => { rq.result.createObjectStore('frames') }
      rq.onsuccess = () => resolve(rq.result)
      rq.onerror = () => resolve(null)
    } catch { resolve(null) }
  })
  return diskDb
}
const asked = <T,>(rq: IDBRequest<T>): Promise<T | null> => new Promise(res => { rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null) })
/** The frames on disk for an engine and strip. */
async function diskFrames(key: string, sigHash: string): Promise<number[]> {
  const db = await disk()
  if (!db) return []
  const keys = await asked(db.transaction('frames').objectStore('frames').getAllKeys(IDBKeyRange.bound([key, sigHash], [key, sigHash, []])))
  return (keys ?? []).map(k => (k as [string, string, number])[2])
}
async function diskRead(key: string, sigHash: string, frame: number): Promise<string | null> {
  const db = await disk()
  if (!db) return null
  return (await asked(db.transaction('frames').objectStore('frames').get([key, sigHash, frame]))) as string | null
}
/** Write frames of one strip; everything else kept for that engine goes. */
async function diskWrite(key: string, sigHash: string, frames: [number, string][], sweep: boolean): Promise<void> {
  const db = await disk()
  if (!db) return
  const tx = db.transaction('frames', 'readwrite')
  const st = tx.objectStore('frames')
  if (sweep) {
    st.delete(IDBKeyRange.bound([key], [key, sigHash], false, true))
    st.delete(IDBKeyRange.bound([key, sigHash, []], [key, []], true, false))
  }
  for (const [f, url] of frames) st.put(url, [key, sigHash, f])
  await new Promise<void>(res => { tx.oncomplete = () => res(); tx.onerror = () => res(); tx.onabort = () => res() })
}

// ── Frames the standalone renderer keeps as files (electron/lookRender.cjs): the look mixer's shots are drawn
// by a program of its own, which goes on with VidBars closed, into a folder per shot and look. An engine takes
// them in as drawn, like its own frames on disk, and reads each when it is shown. ──
/** The file of frame `f` in a renderer's folder. */
const renderFile = (dir: string, f: number): string => `${dir}${dir.includes('\\') ? '\\' : '/'}${String(f).padStart(6, '0')}.jpg`
/** Frames this window drew itself for a shot and look, handed to the renderer's folder so it does not draw
 *  them again. Resolves how many it now has from here. */
export async function handFramesToRenderer(key: string, sigHash: string): Promise<number> {
  const d = window.vidbarsDesktop
  if (!d?.lookRenderKeep || !d.lookRenderFrames) return 0
  const mine = await diskFrames(key, sigHash)
  if (!mine.length) return 0
  const has = new Set((await renderFrames(key, sigHash))?.frames ?? [])
  let n = 0
  for (const f of mine) {
    if (has.has(f)) continue
    const url = await diskRead(key, sigHash, f)
    if (url && await d.lookRenderKeep(key, sigHash, f, url)) n++
  }
  return n
}
async function renderFrames(key: string, sigHash: string): Promise<{ dir: string; frames: number[] } | null> {
  const ask = window.vidbarsDesktop?.lookRenderFrames
  if (!ask || !key.startsWith('mix:') || key.includes('~')) return null
  try { return await ask(key, sigHash) } catch { return null }
}
/** Whether the renderer is drawing this shot with this look (utils/lookMix says): the engine then waits for
 *  its frames instead of drawing the shot a second time beside it. */
let rendererHas: (key: string, sigHash: string) => boolean = () => false
export function setRendererHas(fn: (key: string, sigHash: string) => boolean): void { rendererHas = fn }
/** In how much of a shot the look's figure shading has anything to work on: 0 (the figure was never found) to 1, from a
 *  dozen of its drawn frames. Null while that is not drawn, or when the look has no figure hatching. */
export async function figureSpread(key: string): Promise<number | null> {
  const e = engines.get(key)
  const clip = e?.clip
  if (!e || !clip?.workerId) return null
  const job = heldRequests(e.items.slice(1).filter((x): x is Extract<ChainItem, { kind: 'effect' }> => x.kind === 'effect'), clipDrawSide(Math.max(clip.w, clip.h), drawSideOf(e))).list.find(x => x.job.op === 'formhatch')?.job
  if (!job) return null
  let seen = 0, with_ = 0
  const c = document.createElement('canvas')
  const g = c.getContext('2d', { willReadFrequently: true })!
  c.width = 160; c.height = 90
  const gap = Math.max(1, Math.floor((clip.end - clip.first) / 12))
  for (const ch of clipChunks(clip.first, clip.end, clip.n)) {
    const got = await keptFiles(job, { id: clip.workerId, start: ch.lo, count: ch.hi - ch.lo })
    if (!got) return null
    for (let f = ch.start; f < ch.start + ch.count; f += gap) {
      const p = got.files[f - ch.lo]?.a
      if (!p) return null
      const bmp = await fetch(diskFileUrl(p)).then(r => r.blob()).then(b => createImageBitmap(b, { resizeWidth: 160, resizeHeight: 90, resizeQuality: 'medium' })).catch(() => null)
      if (!bmp) return null
      g.drawImage(bmp, 0, 0); bmp.close()
      const d = g.getImageData(0, 0, 160, 90).data
      let n = 0
      for (let i = 0; i < d.length; i += 4) if (d[i] > 10) n++
      seen++; if (n > 3) with_++
    }
  }
  return seen ? with_ / seen : null
}

/** Told of a shot whose layers turn out to need drawing after all (utils/lookMix had them as drawn). */
let onSlowDraw: (key: string) => void = () => {}
export function setOnSlowDraw(fn: (key: string) => void): void { onSlowDraw = fn }
/** Layers that are there are read back well within this. */
const SLOW_MS = 4000

interface Engine {
  key: string
  items: ChainItem[]
  sig: string
  /** What the tools must draw for it (chain drawingsFor), and when that last changed. */
  needs: string
  needsAt: number
  /** When the strip last changed. */
  sigAt: number
  /** The strip whose frames are the only ones left on disk. */
  swept: string
  clipSig: string
  clip: OpenClip | null
  opening: Promise<void> | null
  /** frame → its drawn picture and the strip it was drawn with. */
  frames: Map<number, { sig: string; needs: string; blob: Blob | null; url?: string; file?: string }>
  /** The strip whose frames on disk have been looked up (and the look-up). */
  diskSig: string
  diskLook: Promise<void> | null
  /** The strip that has frames on disk written by this engine. */
  diskWrote: string
  /** A frame asked for before the clip was open (from its first). */
  wantRel?: number | null
  onFrame: ((c: HTMLCanvasElement) => void) | null
  drawing: boolean
  timer: number
  lastTick: number
  /** The frame on show and what it was drawn with. */
  shown: { frame: number; sig: string } | null
  /** Bumped whenever the engine is dropped or the clip changes. */
  gen: number
}

const engines = new Map<string, Engine>()

const view = (key: string) => useClipMotion.getState().byKey[key]
const subjectOf = (items: ChainItem[]): Source | null => {
  const s = items[0]
  return s?.kind === 'source' && s.video ? s : null
}
const clipSigOf = (s: Source) => `${s.video}|${s.clipIn ?? ''}|${s.clipOut ?? ''}`

/** Give an engine its strip (items, subject first). A strip whose subject is
 *  not a clip drops it. Cheap when nothing changed. */
export function motionAttach(key: string, items: ChainItem[] | null, onFrame?: (c: HTMLCanvasElement) => void,
  /** Show the first frame through the look straight away (the mixer); a
   *  strip waits for Play, its still preview showing meanwhile. */
  opts: { showFirst?: boolean } = {}): void {
  const subject = items ? subjectOf(items) : null
  if (!items || !subject) { motionDrop(key); return }
  let e = engines.get(key)
  const clipSig = clipSigOf(subject)
  if (!e || e.clipSig !== clipSig) {
    if (e) motionDrop(key)
    e = {
      key, items, sig: JSON.stringify(items), needs: drawingsFor(items), needsAt: 0, sigAt: 0, swept: '', clipSig, clip: null, opening: null, frames: new Map(),
      onFrame: onFrame ?? null, drawing: false, timer: 0, lastTick: 0, shown: null, gen: 0,
      diskSig: '', diskLook: null, diskWrote: '',
    }
    engines.set(key, e)
    useClipMotion.setState(s => ({ byKey: { ...s.byKey, [key]: { first: 0, end: 0, fps: 24, frame: 0, playing: false, drawAll: false, drawn: 0, engaged: !!opts.showFirst } } }))
    const made = e
    void ensureOpen(e).then(() => { if (opts.showFirst && engines.get(key) === made) wake(made) })
    void fromDisk(e)
  }
  // (Someone new to show it to has not seen the frame on show: coming back to a shot puts it up again.)
  if (onFrame && onFrame !== e.onFrame) { e.onFrame = onFrame; e.shown = null }
  const sig = JSON.stringify(items)
  if (sig !== e.sig) {
    e.items = items
    e.sig = sig
    const needs = drawingsFor(items)
    if (needs !== e.needs) { e.needs = needs; e.needsAt = performance.now() }
    e.sigAt = performance.now()
    patch(key, { drawn: countDrawn(e) })
    // The frame on show, from its held layers: at once, with the slider.
    const v = view(key)
    if (v?.engaged && e.onFrame) showHeld(e, v.frame)
    // Paused on a frame: draw it again with the new strip.
    wake(e)
  }
  if (onFrame) look(e)
}

// ── The frames held on the GPU (heldFrames): the shot being looked at, the frame on show first, then on ahead of
// the playhead until the whole shot is held. A mix slider then shows at once, paused or playing. ──
const holdOf = (e: Engine): HoldOf | null => (e.clip?.workerId && e.key.startsWith('mix:')
  ? { clip: e.clip, drawSide: clipDrawSide(Math.max(e.clip.w, e.clip.h), drawSideOf(e)), side: heldSide(e.clip, MOTION_SIDE) } : null)
/** The frame the mixer shows of a shot: the playhead, or the one picked while it still shows a single picture. */
function onShow(e: Engine): number {
  const v = view(e.key)!
  return v.engaged ? v.frame : v.first + Math.round((useStillAt.getState().at[e.key] ?? 0) * Math.max(0, v.end - v.first - 1))
}
const canHold = (e: Engine, frame: number): boolean => { const h = holdOf(e); return !!h && heldHas(h, e.items, frame) }
/** Put a frame on show from its held layers. False when it is not held. */
function showHeld(e: Engine, frame: number): boolean {
  const h = holdOf(e)
  if (!h || !e.onFrame || !heldHas(h, e.items, frame)) return false
  const c = heldDraw(h, e.items, frame, !view(e.key)?.playing)
  if (!c) return false
  e.shown = { frame, sig: e.sig }
  e.onFrame(c)
  return true
}
/** The shot being looked at (not its followers: look B, the mask and the source share what it holds). */
let front = ''
let frontAt = 0
let holding = false
function look(e: Engine) {
  if (!e.onFrame || e.key.includes('~') || !e.key.startsWith('mix:')) return
  if (front !== e.key) { front = e.key; frontAt = performance.now() }
  if (!holding) { holding = true; void holdLoop().catch(err => console.warn('[motion] hold', err)).finally(() => { holding = false }) }
}
const nap = (ms: number) => new Promise(r => window.setTimeout(r, ms))
/** Frames read side by side while the whole shot is being held. */
const HOLD_AT_ONCE = 4
async function holdLoop(): Promise<void> {
  // A drawing not there yet is asked for again after a while, not in a loop.
  const missing = new Map<string, number>()
  for (;;) {
    const e = engines.get(front)
    if (!e) return
    await ensureOpen(e)
    const h = holdOf(e), v = view(e.key)
    if (!h || !v || engines.get(front) !== e) { if (engines.get(front) === e) return; continue }
    const gone = (f: number) => performance.now() < (missing.get(`${e.key}|${e.needs}|${f}`) ?? 0)
    const miss = (f: number, ms: number) => missing.set(`${e.key}|${e.needs}|${f}`, performance.now() + ms)
    const sig = e.sig, here = onShow(e)
    const still = () => front === e.key && onShow(e) === here && !view(e.key)?.playing
    /** Put it on show, and from then on the shot shows its own frames. */
    const up = () => {
      if (!still() && !view(e.key)?.playing) return
      if (!canHold(e, here)) return
      if (!view(e.key)?.engaged) patch(e.key, { frame: here, engaged: true })
      if (view(e.key)?.frame === here) showHeld(e, here)
    }
    const alone = `${e.key}|${e.needs}|${here}`
    const settled = !e.needsAt || performance.now() - e.needsAt > SETTLE_MS
    // The frame on show.
    if (!heldHas(h, e.items, here, true) && !gone(here)) {
      const got = await holdFrame(h, e.items, here, here)
      if (got !== 'held') miss(here, got === 'part' ? 3000 : 1500)
      up()
      continue
    }
    if (!v.playing && heldHas(h, e.items, here, true) && alone !== lastFine) {
      // Rested on it: the same frame at its drawings' own size.
      await nap(120)
      if (!still()) continue
      if (await holdFine(h, e.items, here, still)) lastFine = alone
      else miss(here, 3000)
      up()
    } else if (!v.playing && ahead !== alone && heldLacks(h, e.items, here)) {
      // A dial that redraws: this frame alone first, then its stretch of the shot.
      if (!settled) { await nap(120); continue }
      ahead = alone
      patch(e.key, { note: 'Drawing this frame' })
      const needs = e.needs
      const came = await drawAheadOne(h, e.items, here, () => still() && e.needs === needs)
      if (view(e.key)?.note === 'Drawing this frame') patch(e.key, { note: undefined })
      if (came) up()
      continue
    }
    // The rest of the shot, once it has been looked at for a moment, on from the playhead.
    if (performance.now() - frontAt < 900 && !v.playing) { await nap(150); continue }
    const len = v.end - v.first
    const next: number[] = []
    const want = (f: number) => { if (next.length < HOLD_AT_ONCE && !next.includes(f) && !heldHas(h, e.items, f, true) && !gone(f)) next.push(f) }
    // The part that plays (in and out points, a neighbour's end) comes first, from the frame that plays next.
    if (v.playing) {
      const [lo, hi] = partOf(v), from = comesNext(e.key, v)
      for (let k = 0; k < hi - lo && next.length < HOLD_AT_ONCE; k++) want(lo + ((from - lo + k) % (hi - lo)))
    }
    for (let k = 1; k < len && next.length < HOLD_AT_ONCE; k++) want(v.first + ((here - v.first + k) % len))
    if (!next.length) {
      // Everything that can be held is. A drawing still being made is looked for again.
      if ([...missing.values()].some(t => t > performance.now()) && e.sig === sig) { await nap(500); continue }
      return
    }
    const got = await Promise.all(next.map(f => holdFrame(h, e.items, f, here)))
    got.forEach((g, i) => { if (g !== 'held') miss(next[i], g === 'full' ? 20_000 : 5000) })
    await nap(0)
  }
}
let lastFine = ''
let ahead = ''
// Who is who was found for a stretch of a shot: what is on show is put together again with each one's own colour.
setOnCast(() => { lastFine = ''; const e = engines.get(front); if (e) look(e) })

/** Whether a frame can be put on show now, in any version (`rel`: counted from the clip's first; unset:
 *  the one at the playhead). A changed look keeps its last picture up until the new one is made. */
export function motionHolds(key: string, rel?: number): boolean {
  const e = engines.get(key), v = view(key)
  const f = !v ? 0 : rel === undefined ? v.frame : v.first + rel
  return !!e && !!v && (e.frames.has(f) || canHold(e, f))
}
/** The frame at the playhead is from before the last change. */
export function motionStale(key: string): boolean {
  const e = engines.get(key), v = view(key)
  if (!e || !v) return false
  const h = holdOf(e)
  if (h && heldHas(h, e.items, v.frame)) return heldStale(h, e.items, v.frame)
  const f = e.frames.get(v.frame)
  return !!f && f.sig !== e.sig
}

/** Forget an engine: its frames and its state. */
export function motionDrop(key: string): void {
  const e = engines.get(key)
  if (!e) return
  e.gen++
  window.clearInterval(e.timer)
  engines.delete(key)
  useClipMotion.setState(s => {
    if (!s.byKey[key]) return s
    const byKey = { ...s.byKey }
    delete byKey[key]
    return { byKey }
  })
}

/** Let the still preview back (a frame was picked for it): the engine keeps
 *  what it drew, and takes over again when it is played. */
export function motionRest(key: string): void {
  const e = engines.get(key)
  if (!e) return
  window.clearInterval(e.timer)
  // (A mixer's shot goes on being drawn meanwhile; a strip draws only what it plays.)
  patch(key, { playing: false, engaged: false, ...(key.startsWith('mix:') ? {} : { drawAll: false }) })
  look(e)
}

/** Which frame of its clip a still preview shows, 0 (first) to 1 (last), by
 *  the same key as its engine. Not kept between sessions. */
export const useStillAt = create<{ at: Record<string, number> }>(() => ({ at: {} }))
export function setStillAt(key: string, v: number): void {
  const at = Math.max(0, Math.min(1, v))
  useStillAt.setState(s => (s.at[key] === at ? s : { at: { ...s.at, [key]: at } }))
}

const stills = new Map<string, Promise<string | null>>()
/** One frame of a clip as a full-size picture url: what a still preview
 *  draws on, so judging a look does not wait for the whole clip to be drawn
 *  (a video card's poster is a thumbnail, far too small to judge by).
 *  `at` 0..1 through the part that plays. null when it cannot be read. */
export function clipStill(s: { video?: string; clipIn?: number; clipOut?: number; label?: string }, at = 0): Promise<string | null> {
  if (!s.video) return Promise.resolve(null)
  const key = `${s.video}|${s.clipIn ?? ''}|${s.clipOut ?? ''}|${at.toFixed(4)}`
  const hit = stills.get(key)
  if (hit) return hit
  const p = openClip({ url: s.video, clipIn: s.clipIn, clipOut: s.clipOut, label: s.label }).then(async c => {
    if ('error' in c) return null
    const f = Math.max(c.first, Math.min(c.end - 1, c.first + Math.round(at * (c.end - c.first - 1))))
    const got = await c.read(f, f + 1)
    return 'error' in got ? null : got.urls[0] ?? null
  }).catch(() => null)
  stills.set(key, p)
  void p.then(u => { if (!u) stills.delete(key) })
  while (stills.size > 200) stills.delete(stills.keys().next().value!)
  return p
}

/** Is this engine showing frames of its own (so a still preview steps aside)? */
export const motionEngaged = (key: string): boolean => !!view(key)?.engaged

/** Take in the frames on disk for the engine's strip as it is now: they count
 *  as drawn, and are read when shown. Done once per strip. */
function fromDisk(e: Engine): Promise<void> {
  if (e.diskSig === e.sig && e.diskLook) return e.diskLook
  const sig = e.sig, needs = e.needs
  e.diskSig = sig
  e.diskLook = Promise.all([diskFrames(e.key, hashOf(sig)), renderFrames(e.key, hashOf(sig))]).then(([fs, kept]) => {
    if (engines.get(e.key) !== e || e.sig !== sig || (!fs.length && !kept?.frames.length)) return
    for (const f of fs) if (e.frames.get(f)?.sig !== sig) e.frames.set(f, { sig, needs, blob: null })
    // The renderer's files: also over a frame this engine drew itself, which is only kept for the session.
    for (const f of kept?.frames ?? []) { const x = e.frames.get(f); if (x?.sig !== sig || (!x.blob && !x.file)) e.frames.set(f, { sig, needs, blob: null, file: renderFile(kept!.dir, f) }) }
    if (fs.length) e.diskWrote = sig
    patch(e.key, { drawn: countDrawn(e) })
    const v = view(e.key)
    // A shot arrived at whose frames are there: its own frame, not a still drawn for it.
    if (v && !v.engaged && e.onFrame && e.clip && e.frames.has(onShow(e))) patch(e.key, { frame: onShow(e), engaged: true })
    if (view(e.key)?.engaged) void show(e, view(e.key)!.frame)
  })
  return e.diskLook
}

function ensureOpen(e: Engine): Promise<void> {
  if (e.clip) return Promise.resolve()
  if (e.opening) return e.opening
  const s = subjectOf(e.items)!
  const gen = e.gen
  e.opening = openClip({ url: s.video!, clipIn: s.clipIn, clipOut: s.clipOut, label: s.label }).then(c => {
    if (e.gen !== gen || engines.get(e.key) !== e) return
    if ('error' in c) { patch(e.key, { error: c.error }); return }
    e.clip = c
    patch(e.key, { first: c.first, end: c.end, fps: c.fps, frame: c.first, error: undefined })
    if (e.wantRel != null) { const w = e.wantRel; e.wantRel = null; motionSeek(e.key, w, true) }
  }).finally(() => { e.opening = null })
  return e.opening
}

function countDrawn(e: Engine): number {
  // A mix slider moved: what is drawn stays drawn, its frames are only put together again.
  let n = 0
  // (Only the frames that play: a shot trimmed since may hold one outside.)
  for (const [k, f] of e.frames) if ((f.sig === e.sig || f.needs === e.needs) && (!e.clip || (k >= e.clip.first && k < e.clip.end))) n++
  return n
}

/** Play or pause. Playing from the end starts again at the beginning. */
export function motionPlay(key: string, on: boolean): void {
  const e = engines.get(key)
  if (!e) return
  patch(key, { playing: on, engaged: true })
  look(e)
  window.clearInterval(e.timer)
  if (on) {
    e.lastTick = performance.now()
    e.timer = window.setInterval(() => tick(e), 1000 / 60)
  }
  wake(e)
}

/** The part of the clip that plays (frames from its first; null: all of it).
 *  `jump`: playing goes to its start at the next frame (arriving at a shot). */
const jumps = new Set<string>()
export function motionRange(key: string, lo: number | null, hi: number | null, jump = false): void {
  if (!engines.get(key)) return
  const v = view(key)
  const a = lo ?? undefined, b = hi != null && isFinite(hi) ? hi : undefined
  if (v && (v.lo !== a || v.hi !== b)) patch(key, { lo: a, hi: b })
  if (jump) jumps.add(key)
}

/** Draw every frame of the clip (on), or only what playing needs (off). */
export function motionDrawAll(key: string, on: boolean): void {
  const e = engines.get(key)
  if (!e) return
  patch(key, { drawAll: on, engaged: true })
  wake(e)
}

/** Show frame `f` (a scrub, or stepping). */
export function motionSeek(key: string, f: number, rel = false): void {
  const e = engines.get(key)
  const v = view(key)
  if (!e) return
  // `rel`: counted from the clip's first frame. Not open yet: gone to once it is.
  if (!v || !e.clip) { if (rel) e.wantRel = f; return }
  const frame = Math.max(v.first, Math.min(v.end - 1, Math.round(rel ? v.first + f : f)))
  patch(key, { frame, engaged: true })
  void show(e, frame)
  look(e)
  wake(e)
}

/** Advance the playhead at the clip's rate, waiting on a frame not drawn yet. */
/** The part of a shot that plays, [lo, hi), in the whole file's frames. */
function partOf(v: MotionView): [number, number] {
  const lo = Math.min(v.end - 1, v.first + Math.max(0, v.lo ?? 0))
  return [lo, Math.max(lo + 1, Math.min(v.end, v.first + (v.hi ?? Infinity)))]
}
/** The frame that plays after the one on show. */
function comesNext(key: string, v: MotionView): number {
  const [lo, hi] = partOf(v)
  return jumps.has(key) || v.frame + 1 >= hi || v.frame < lo ? lo : v.frame + 1
}

function tick(e: Engine) {
  const v = view(e.key)
  if (!v || !v.playing || !e.clip) { e.lastTick = performance.now(); return }
  const now = performance.now()
  const step = 1000 / Math.max(1, v.fps)
  if (now - e.lastTick < step) return
  e.lastTick = now - Math.min(step, now - e.lastTick - step)
  const next = comesNext(e.key, v)
  // Not drawn yet (in any version): hold here until it is.
  if (!e.frames.has(next) && !canHold(e, next)) { if (!e.drawing) wake(e); return }
  // (A jump stands until its frame is there to be shown.)
  jumps.delete(e.key)
  patch(e.key, { frame: next })
  void show(e, next)
  // A frame shown from an older strip: draw it again ahead of the rest.
  wake(e)
}

/** Put a drawn frame on show (the newest version of it there is). */
async function show(e: Engine, frame: number): Promise<void> {
  if (showHeld(e, frame)) return
  const f = e.frames.get(frame)
  if (!f || !e.onFrame) return
  if (e.shown && e.shown.frame === frame && e.shown.sig === f.sig) return
  e.shown = { frame, sig: f.sig }
  try {
    let bmp: ImageBitmap | HTMLImageElement
    if (f.blob) bmp = await createImageBitmap(f.blob)
    else {
      // A frame kept on disk from before a reload.
      const ck = `${e.key}|${f.sig.length}|${hashOf(f.sig)}|${frame}`
      let url = f.url ?? (f.file ? diskFileUrl(f.file) : null) ?? readBack.get(ck) ?? null
      if (!url) {
        url = await diskRead(e.key, hashOf(f.sig), frame)
        // Kept in memory for a while: scrubbing back and forth reads a frame once.
        if (url) { readBack.set(ck, url); if (readBack.size > READ_BACK) readBack.delete(readBack.keys().next().value as string) }
      }
      if (!url) { e.frames.delete(frame); e.shown = null; patch(e.key, { drawn: countDrawn(e) }); wake(e); return }
      const img = new Image()
      img.src = url
      await img.decode()
      bmp = img
    }
    // A newer frame went on show meanwhile.
    if (e.shown?.frame !== frame || view(e.key)?.frame !== frame) { if ('close' in bmp) bmp.close(); return }
    const c = document.createElement('canvas')
    c.width = 'naturalWidth' in bmp ? bmp.naturalWidth : bmp.width; c.height = 'naturalHeight' in bmp ? bmp.naturalHeight : bmp.height
    c.getContext('2d')!.drawImage(bmp, 0, 0)
    if ('close' in bmp) bmp.close()
    e.onFrame?.(c)
  } catch { /* a frame that will not decode is drawn again */ }
}

/** The next frame to draw, or null: the one on show first, then on from the
 *  playhead (round to the start) while playing or drawing all. */
function nextToDraw(e: Engine): number | null {
  const v = view(e.key)
  if (!v || !e.clip) return null
  const stale = (f: number) => e.frames.get(f)?.sig !== e.sig
  // Paused: the frame on show first. Playing: the frames AHEAD of it (it
  // is already on show; by the time it is drawn again the playhead has
  // moved on), and itself last.
  if (!v.playing) {
    if (stale(v.frame)) return v.frame
    if (!v.drawAll) return null
  }
  const len = v.end - v.first, from = v.playing ? comesNext(e.key, v) : v.frame + 1
  for (let k = 0; k < len; k++) {
    const f = v.first + ((from - v.first + k) % len)
    if (stale(f)) return f
  }
  return null
}

/** Look again at what is on disk for an engine's strip (the renderer has drawn more of it). */
export function motionRescan(key: string): void {
  const e = engines.get(key)
  if (!e) return
  e.diskSig = ''
  void fromDisk(e).then(() => { if (engines.get(key) === e) wake(e) })
}

/** Start the drawer if there is drawing to do. */
function wake(e: Engine) {
  if (e.drawing) return
  e.drawing = true
  void drawLoop(e).finally(() => { e.drawing = false })
}

const drawSideOf = (e: Engine): number => (e.key.startsWith('mix:') ? MIX_DRAW_SIDE : RUN_DRAW_SIDE)

async function drawLoop(e: Engine): Promise<void> {
  const gen = e.gen
  await ensureOpen(e)
  for (;;) {
    if (e.gen !== gen || engines.get(e.key) !== e || !e.clip) return
    // What is on disk for this strip is not drawn again.
    await fromDisk(e)
    if (e.gen !== gen || engines.get(e.key) !== e || !e.clip) return
    const f = nextToDraw(e)
    if (f === null) {
      patch(e.key, { note: undefined })
      // All of it is on disk with this strip: the frames of the strips before go.
      if (e.diskWrote === e.sig && e.swept !== e.sig && countNow(e) >= e.clip.end - e.clip.first) { e.swept = e.sig; void diskWrite(e.key, hashOf(e.sig), [], true) }
      return
    }
    // The renderer is drawing this shot with this look: its frames are taken in as they land (motionRescan).
    if (rendererHas(e.key, hashOf(e.sig))) { patch(e.key, { note: 'Being drawn by the renderer' }); return }
    const chunk = clipChunks(e.clip.first, e.clip.end, e.clip.n).find(c => f >= c.start && f < c.start + c.count)
    if (!chunk) return
    // Still being changed: the frame on show follows from what is held; the shot is put together once it rests.
    if (e.sigAt && performance.now() - e.sigAt < SETTLE_MS) { await nap(120); continue }
    // Everything drawn already: its frames are put together from the layers, a few side by side, waiting for nobody.
    const put = await stack(e, chunk, gen)
    if (put === 'gone') return
    if (put === 'some') continue
    // The slow part first, off the clip lane: the drawing tools draw the chunk
    // (minutes), while other shots' frames go on being put together. Then
    // its frames are put together from what was drawn (quick).
    if (e.clip.workerId && stripNeedsAux(e.items)) {
      const v = view(e.key)
      if (v && !v.note) patch(e.key, { note: `Drawing frame ${Math.max(1, chunk.start - v.first + 1)} of ${v.end - v.first}` })
      // A slider that needs new drawings, still being dragged: only where it comes to rest is drawn.
      while (e.needsAt && performance.now() - e.needsAt < SETTLE_MS) await new Promise(r => window.setTimeout(r, 100))
      const needs = e.needs
      const same = () => e.gen === gen && engines.get(e.key) === e && e.needs === needs
      let poll = 0
      const slow = window.setTimeout(() => { if (same()) onSlowDraw(e.key) }, SLOW_MS)
      // Moved on meanwhile: go round again for what is needed now, without sitting the old drawing out.
      await Promise.race([
        warmChain(e.items, { id: e.clip.workerId, start: chunk.lo, count: chunk.hi - chunk.lo }, Math.max(e.clip.w, e.clip.h), drawSideOf(e), same),
        new Promise<void>(r => { poll = window.setInterval(() => { if (!same()) r() }, 100) }),
      ])
      window.clearInterval(poll); window.clearTimeout(slow)
      if (!same()) continue
      if (e.gen !== gen || engines.get(e.key) !== e || !e.clip) return
    }
    const err = await drawChunk(e, chunk, f, gen)
    if (err) { patch(e.key, { error: err, note: undefined, playing: false, drawAll: false }); window.clearInterval(e.timer); return }
  }
}

/** Frames of the strip as it is now (countDrawn counts those whose drawings are there too). */
function countNow(e: Engine): number {
  let n = 0
  for (const [k, f] of e.frames) if (f.sig === e.sig && k >= e.clip!.first && k < e.clip!.end) n++
  return n
}

/** Put the next few frames of a chunk together from their kept layers. 'none': they are not all drawn. */
async function stack(e: Engine, ch: ClipChunkPlan, gen: number): Promise<'some' | 'none' | 'gone'> {
  const h = holdOf(e), v = view(e.key)
  if (!h || !v) return 'none'
  // Playing from what is held: the GPU and this thread are the player's. The kept frames are brought up after.
  if (v.playing && canHold(e, v.frame)) { await nap(400); return 'some' }
  const items = e.items, sig = e.sig, needs = e.needs
  const len = v.end - v.first
  const next: number[] = []
  for (let k = 0; k < len && next.length < 3; k++) {
    const f = v.first + ((v.frame - v.first + k) % len)
    if (f >= ch.start && f < ch.start + ch.count && e.frames.get(f)?.sig !== sig) next.push(f)
  }
  if (!v.drawAll && !v.playing) next.length = Math.min(1, next.length)
  const made = await Promise.all(next.map(f => stackOnce({ ...h, side: MOTION_SIDE }, items, f)))
  if (e.gen !== gen || engines.get(e.key) !== e) return 'gone'
  let some = false
  for (const [i, c] of made.entries()) {
    if (!c) continue
    some = true
    if (e.sig === sig) await keepFrame(e, next[i], c, sig, needs)
    c.width = c.height = 0
  }
  if (some && e.sig === sig) { patch(e.key, { note: undefined, error: undefined, drawn: countDrawn(e) }); const now = view(e.key); if (now && next.includes(now.frame)) void show(e, now.frame) }
  return some ? 'some' : 'none'
}

/** Keep a finished frame: in memory, and on disk once its strip has a few (a dial being dragged draws one frame
 *  per value and must not push out a drawn shot). False when it came out empty. */
async function keepFrame(e: Engine, f: number, canvas: HTMLCanvasElement, sig: string, needs: string): Promise<boolean> {
  const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/jpeg', 0.88))
  let kept: string | undefined
  try { kept = canvas.toDataURL('image/jpeg', 0.88) } catch { /* not kept on disk */ }
  if (!blob) return false
  e.frames.delete(f)
  e.frames.set(f, { sig, needs, blob, url: kept })
  if (sig === e.sig && !e.key.includes('~')) {
    const mine = [...e.frames.entries()].filter(([, x]) => x.sig === sig)
    if (mine.length >= DISK_AFTER) {
      const put = mine.filter(([, x]) => x.url).map(([n, x]) => [n, x.url!] as [number, string])
      for (const [, x] of mine) x.url = undefined
      e.diskWrote = sig
      // (The frames of the strip before stay until all of this one's are there: they go on showing meanwhile.)
      if (put.length) void diskWrite(e.key, hashOf(sig), put, false)
    }
  }
  // Keep the newest; the oldest go first.
  while (e.frames.size > KEEP_FRAMES) e.frames.delete(e.frames.keys().next().value!)
  return true
}

/** One frame of the clip through the strip at `side` on its long edge (the
 *  mixer's 100% view: the playing frames are MOTION_SIDE), from the chunk's
 *  kept drawings. Null when it cannot be made. */
export async function motionFrameAt(key: string, frame: number, side: number): Promise<HTMLCanvasElement | null> {
  const e = engines.get(key)
  if (!e) return null
  await ensureOpen(e)
  const clip = e.clip
  if (!clip) return null
  const ch = clipChunks(clip.first, clip.end, clip.n).find(c => frame >= c.start && frame < c.start + c.count)
  if (!ch) return null
  const items = e.items
  const aux = stripNeedsAux(items)
  if (aux && clip.workerId) await warmChain(items, { id: clip.workerId, start: ch.lo, count: ch.hi - ch.lo }, Math.max(clip.w, clip.h), drawSideOf(e))
  return clipLane(async () => {
    const got = await clip.read(ch.lo, ch.hi)
    if ('error' in got) return null
    if (aux) {
      if (!clip.workerId) { got.release(); return null }
      setClipChunk({ id: clip.workerId, start: ch.lo, count: ch.hi - ch.lo, total: clip.n, urls: got.urls })
    }
    try {
      const t = frame - ch.lo
      if (t >= got.urls.length) return null
      const s = items[0] as Source
      const r = await runChain([{ ...s, url: got.urls[t], video: undefined }, ...items.slice(1)], side, false, { drawSide: drawSideOf(e) })
      forgetImage(got.urls[t])
      for (const o of r.outputs.slice(1)) o.canvas.width = o.canvas.height = 0
      return r.outputs[0]?.canvas ?? null
    } finally {
      if (aux) setClipChunk(null)
      got.release()
    }
  })
}

/** Draw the frames of one chunk that need it, from `from` on (then the ones
 *  before it), while that chunk is still what is wanted next. Resolves an
 *  error, or null. */
async function drawChunk(e: Engine, ch: ClipChunkPlan, from: number, gen: number): Promise<string | null> {
  const clip = e.clip!
  const v0 = view(e.key)!
  const total = v0.end - v0.first
  const needs = e.needs
  return clipLane(async () => {
    const got = await clip.read(ch.lo, ch.hi)
    if ('error' in got) return got.error
    const aux = stripNeedsAux(e.items)
    if (aux) {
      if (!clip.workerId) { got.release(); return 'The drawing cards play in the VidBars desktop app' }
      setClipChunk({ id: clip.workerId, start: ch.lo, count: ch.hi - ch.lo, total: clip.n, urls: got.urls })
    }
    let made = 0
    try {
      for (;;) {
        if (e.gen !== gen || engines.get(e.key) !== e) return null
        // Changed to one that needs other drawings: those first, off the lane.
        if (e.needs !== needs) return null
        await fromDisk(e)
        const f = nextToDraw(e)
        // Wanted next is in another chunk: let go of this one.
        if (f === null || f < ch.start || f >= ch.start + ch.count) return null
        // Drawing ahead gives way to whoever else waits for the lane (a shot
        // being looked at, a dial just moved), a few frames at a time.
        if (made >= 8 && clipLaneWaiting() && !view(e.key)?.playing) return null
        made++
        const t = f - ch.lo
        if (t >= got.urls.length) {
          // The file holds fewer frames than its header said: it ends here.
          return f === from ? `The clip ends at frame ${ch.lo + got.urls.length}` : null
        }
        const v = view(e.key)!
        patch(e.key, { note: aux ? `Drawing frame ${f - v.first + 1} of ${total}` : `Frame ${f - v.first + 1} of ${total}` })
        const sig = e.sig
        const items = e.items
        const s = items[0] as Source
        const r = await runChain([{ ...s, url: got.urls[t], video: undefined }, ...items.slice(1)], MOTION_SIDE, false, { drawSide: drawSideOf(e) })
        forgetImage(got.urls[t])
        const failed = aux ? clipChunkError() : null
        if (failed) return failed
        const out = r.outputs[0]
        for (const o of r.outputs.slice(1)) o.canvas.width = o.canvas.height = 0
        if (!out) return r.error ?? 'Nothing came out'
        const ok = e.gen === gen ? await keepFrame(e, f, out.canvas, sig, needs) : true
        out.canvas.width = out.canvas.height = 0
        if (!ok) return 'A frame came back empty'
        if (e.gen !== gen) return null
        patch(e.key, { drawn: countDrawn(e) })
        const now = view(e.key)
        if (now && now.frame === f) void show(e, f)
      }
    } finally {
      if (aux) setClipChunk(null)
      got.release()
    }
  })
}
