// heldFrames.ts — a shot's drawn layers held on the GPU, so a mix slider shows at once.
//
// The film's own mixer (sketchLook tools_scale/mixer.py) keeps a shot's layers in memory and only puts them
// together again when a slider moves: a few milliseconds, the same frame, nothing waiting. This is that, for
// the look mixer here. A frame is held as its picture and each drawing's layers, by what the drawing is made
// with (aiEffects request keys), so:
//
//   - a mix slider (Line mix, Shading mix, a Strength, a Show) puts the same layers together again;
//   - two looks that share drawings (look B, the mask) share what is held;
//   - a dial that needs a new drawing changes ONE drawing: the others stay held, and until it is there the
//     last one of that card goes on showing.
//
// Read from the files the drawing tools keep. Nothing here asks for a chunk to be drawn, and nothing here
// waits for a lane.

import { fx, type FxEngine, type Tex } from './fxEngine'
import { drawHeld, heldNeeds, type ChainItem } from './chain'
import { castTex, foreTex, drawOne, findCast, greyLayer, keptFiles, type HeldLayers } from './aiEffects'
import { clipChunks, type OpenClip } from './clipSource'
import { diskFileUrl } from '../diskUrl'

/** GPU memory the held frames may take, all shots together. Past it the frames furthest from the one on show go. */
const BUDGET = 2.6 * 1024 * 1024 * 1024

/** The size a shot's frames are held at, so that ALL of them fit: one that is held only in part stalls as it
 *  plays round. `most` for a short shot, less for a long one (a paused frame is shown at its drawings' own size
 *  all the same). About 46 bytes a pixel for the film look: its picture and 19 layers. */
export function heldSide(clip: OpenClip, most: number): number {
  const ratio = Math.min(clip.w, clip.h) / Math.max(1, clip.w, clip.h) || 1
  return Math.round(Math.max(320, Math.min(most, Math.sqrt((BUDGET * 0.93) / (Math.max(1, clip.end - clip.first) * 46 * ratio)))) / 2) * 2
}

type Need = NonNullable<ReturnType<typeof heldNeeds>>[number]
interface Layer extends HeldLayers { bytes: number; slot: string
  /** Made for this frame alone, ahead of its chunk's own drawing. */
  ahead?: boolean }
interface Frame { pic: Tex; layers: Map<string, Layer>; bytes: number }
type Files = Awaited<ReturnType<typeof keptFiles>>
interface Shot {
  frames: Map<number, Frame>
  /** The frame on show once more, at the size its drawings were made: what a paused picture is judged by. */
  fine: { frame: number; held: Frame } | null
  files: Map<string, Files>
  /** Who is who, being found (castFiles). */
  finding: Set<string>
  reads: Map<number, Promise<string[] | null>>
  /** Per card and kind of drawing, the newest one a frame was put together from. */
  last: Map<string, string>
  used: number
}

/** What is needed to hold a clip's frames: the clip, and the size its drawings are asked for at. */
export interface HoldOf { clip: OpenClip; drawSide: number; side: number }

const shots = new Map<string, Shot>()
let engine: FxEngine | null = null
let total = 0

const idOf = (h: HoldOf) => `${h.clip.workerId}|${h.clip.first}|${h.clip.end}|${h.drawSide}`
function shotOf(h: HoldOf): Shot | null {
  const e = fx()
  if (!e) return null
  // A GPU reset took every held layer with it.
  if (e !== engine) { shots.clear(); total = 0; engine = e }
  const id = idOf(h)
  let s = shots.get(id)
  if (!s) { s = { frames: new Map(), fine: null, files: new Map(), finding: new Set(), reads: new Map(), last: new Map(), used: 0 }; shots.set(id, s) }
  s.used = performance.now()
  return s
}

const needsCache = new Map<string, Need[] | null>()
/** What a strip needs held, or null when it cannot be put together this way. */
function needsOf(h: HoldOf, items: ChainItem[]): Need[] | null {
  if (!h.clip.workerId) return null
  const k = `${h.drawSide}|${JSON.stringify(items.slice(1))}`
  let n = needsCache.get(k)
  if (n === undefined) {
    n = heldNeeds(items, h.drawSide)
    needsCache.set(k, n)
    if (needsCache.size > 60) needsCache.delete(needsCache.keys().next().value!)
  }
  return n
}

/** The held layers for a strip on one frame: each drawing it needs, or (`stale`) that card's last one while the
 *  new one is being made. Null when one is missing. */
function layersFor(s: Shot, f: Frame, needs: Need[], stale: boolean): Map<string, HeldLayers> | null {
  const out = new Map<string, HeldLayers>()
  for (const n of needs) {
    const l = f.layers.get(n.key) ?? (stale && !n.optional ? f.layers.get(s.last.get(n.slot) ?? '') ?? [...f.layers.values()].filter(x => x.slot === n.slot).pop() : undefined)
    if (!l && n.optional) continue
    if (!l) return null
    out.set(n.key, l)
  }
  return out
}

/** Who is who on this frame, when that is found; asked for when it is not, and then said to whoever shows the shot. */
let onCast: (clipId: string) => void = () => {}
export const setOnCast = (f: typeof onCast) => { onCast = f }
function castFiles(s: Shot, h: HoldOf, n: Need, frame: number): Record<string, string> | null {
  const ch = chunkAt(h, frame)
  if (!ch) return null
  const k = `${ch.lo}|${n.key}`, got = s.files.get(k)
  if (got) return got.files[frame - ch.lo] ?? null
  if (!s.finding.has(k)) {
    s.finding.add(k)
    void findCast(n.job, { id: h.clip.workerId!, start: ch.lo, count: ch.hi - ch.lo }).then(r => {
      if (!r) { window.setTimeout(() => s.finding.delete(k), 60_000); return }
      s.files.set(k, r)
      onCast(h.clip.workerId!)
    })
  }
  return null
}
const chunkAt = (h: HoldOf, frame: number) => clipChunks(h.clip.first, h.clip.end, h.clip.n).find(c => frame >= c.start && frame < c.start + c.count)

/** Can this frame be put on show from what is held, now? `exact`: with the drawings the strip asks for, as its
 *  chunk was drawn. */
export function heldHas(h: HoldOf, items: ChainItem[], frame: number, exact = false): boolean {
  const s = shots.get(idOf(h)), needs = needsOf(h, items), f = s?.frames.get(frame)
  if (!s || !needs || !f || engine?.gl.isContextLost()) return false
  return exact ? needs.every(n => (n.optional ? f.layers.has(n.key) || !castFiles(s, h, n, frame) : f.layers.has(n.key) && !f.layers.get(n.key)!.ahead)) : !!layersFor(s, f, needs, true)
}

/** Is the frame put together with a drawing from before the last change, its new one still being made? */
export function heldStale(h: HoldOf, items: ChainItem[], frame: number): boolean {
  const f = shots.get(idOf(h))?.frames.get(frame), needs = needsOf(h, items)
  return !!f && !!needs && needs.some(n => !n.optional && !f.layers.has(n.key))
}

/** Does the frame lack only a drawing or two (a dial moved), so that it can be drawn by itself in seconds? */
export function heldLacks(h: HoldOf, items: ChainItem[], frame: number): boolean {
  const f = shots.get(idOf(h))?.frames.get(frame), n = f && needsOf(h, items)?.filter(x => !x.optional && !f.layers.has(x.key)).length
  return !!n && n <= 3
}

/** The frame through the strip, at once, or null when it is not held. `fine`: at the drawings' own size when
 *  that is held (a paused picture). */
export function heldDraw(h: HoldOf, items: ChainItem[], frame: number, fine = false): HTMLCanvasElement | null {
  const s = shots.get(idOf(h)), needs = needsOf(h, items)
  if (!s || !needs || fx() !== engine) return null
  s.used = performance.now()
  for (const f of [fine && s.fine?.frame === frame ? s.fine.held : null, s.frames.get(frame)]) {
    const held = f && layersFor(s, f, needs, true)
    if (!f || !held) continue
    for (const n of needs) if (f.layers.has(n.key)) s.last.set(n.slot, n.key)
    return drawHeld(items, h.drawSide, f.pic, held)
  }
  return null
}

type Picture = HTMLImageElement | ImageBitmap
/** A picture file, decoded. Read as bytes first: an <img>'s decode() refuses good files when dozens are asked for
 *  at once, and takes about three times as long (measured 2026-12-15: 40 layers in 55 ms against 150). */
async function decode(url: string): Promise<Picture | null> {
  if (!url.startsWith('data:')) try {
    const r = await fetch(url)
    if (r.ok) {
      const b = await r.blob(), p = await createImageBitmap(b)
      // One flat colour (a layer with nothing on it): a PNG of nothing but itself. Held as a few pixels.
      if (b.size * 400 < p.width * p.height) flat.add(p)
      return p
    }
  } catch { /* as an image, then */ }
  const img = new Image()
  img.src = url
  for (let n = 0; n < 3; n++) {
    try { await img.decode(); return img } catch { await new Promise(r => setTimeout(r, 100 * (n + 1))) }
  }
  return null
}
const flat = new WeakSet<object>()
const close = (p: Picture | null | undefined) => { if (p && 'close' in p) p.close() }
const bytesOf = (t: Tex, grey: boolean) => t.w * t.h * (grey ? 1 : 4)

/** A layer's pictures onto the GPU at `side`. */
function upload(e: FxEngine, op: string, imgs: Record<string, Picture | null>, side: number): { tex: Record<string, Tex>; bytes: number } {
  const tex: Record<string, Tex> = {}
  let bytes = 0
  if (op === 'fore') {
    const t = foreTex(e, imgs, side)
    if (t) { tex.fore = e.hold(t, true); e.release(t); bytes = bytesOf(tex.fore, true) }
    return { tex, bytes }
  }
  if (op === 'who') {
    const t = castTex(e, imgs)
    if (t) { tex.who = e.hold(t); e.release(t); bytes = bytesOf(tex.who, false) }
    return { tex, bytes }
  }
  for (const [n, img] of Object.entries(imgs)) {
    if (!img) continue
    const grey = greyLayer(op, n)
    const up = e.upload(img, flat.has(img) ? 16 : side)
    tex[n] = e.hold(up, grey)
    e.release(up)
    bytes += bytesOf(tex[n], grey)
  }
  return { tex, bytes }
}

function dropLayer(f: Frame, key: string) {
  const l = f.layers.get(key)
  if (!l) return
  for (const t of Object.values(l.tex)) engine!.drop(t)
  f.layers.delete(key)
  f.bytes -= l.bytes
  total -= l.bytes
}
function dropFrame(f: Frame) {
  for (const k of [...f.layers.keys()]) dropLayer(f, k)
  engine!.drop(f.pic)
  total -= f.bytes
}

/** Make room: other shots first, the one unused longest; then this shot's frames furthest from `at`, as long as
 *  they are further than `frame`. False when `frame` itself is the furthest. */
function room(s: Shot, h: HoldOf, frame: number, at: number): boolean {
  while (total > BUDGET) {
    const old = [...shots.entries()].filter(([, x]) => x !== s && (x.frames.size || x.fine)).sort((a, b) => a[1].used - b[1].used)[0]
    if (old) { dropShot(old[0]); continue }
    // Ahead of the playhead counts as near: it is what plays next.
    const len = h.clip.end - h.clip.first
    const far = (f: number) => (((f - at) % len) + len) % len
    const last = [...s.frames.keys()].sort((a, b) => far(b) - far(a))[0]
    if (last === undefined || far(last) <= far(frame)) return false
    dropFrame(s.frames.get(last)!)
    s.frames.delete(last)
  }
  return true
}
function dropShot(id: string) {
  const s = shots.get(id)
  if (!s) return
  for (const f of s.frames.values()) dropFrame(f)
  if (s.fine) dropFrame(s.fine.held)
  shots.delete(id)
}
/** Frames held for shots nobody has looked at for a while go. */
if (typeof window !== 'undefined') window.setInterval(() => {
  if (!engine || engine.gl.isContextLost()) return
  for (const [id, s] of shots) if (performance.now() - s.used > 4 * 60_000) dropShot(id)
}, 30_000)

/** Where a frame's drawing lies in the tools' files, or null when it is not drawn. A miss is asked again. */
async function filesFor(s: Shot, h: HoldOf, n: Need, frame: number): Promise<{ files: Record<string, string>; colors?: HeldLayers['colors'] } | null> {
  const ch = clipChunks(h.clip.first, h.clip.end, h.clip.n).find(c => frame >= c.start && frame < c.start + c.count)
  if (!ch) return null
  const k = `${ch.lo}|${n.key}`
  let got = s.files.get(k)
  if (!got) {
    got = await keptFiles(n.job, { id: h.clip.workerId!, start: ch.lo, count: ch.hi - ch.lo })
    if (!got) return null
    s.files.set(k, got)
  }
  const files = got.files[frame - ch.lo]
  return files ? { files, colors: got.colors } : null
}
/** The frame's own picture, as the clip reads it. */
async function pictureUrl(s: Shot, h: HoldOf, frame: number): Promise<string | null> {
  const ch = clipChunks(h.clip.first, h.clip.end, h.clip.n).find(c => frame >= c.start && frame < c.start + c.count)
  if (!ch) return null
  let p = s.reads.get(ch.lo)
  if (!p) {
    p = h.clip.read(ch.lo, ch.hi).then(r => ('error' in r ? null : r.urls), () => null)
    s.reads.set(ch.lo, p)
    void p.then(u => { if (!u) s.reads.delete(ch.lo) })
  }
  return (await p)?.[frame - ch.lo] ?? null
}

async function readInto(s: Shot, h: HoldOf, needs: Need[], frame: number, have: Frame | undefined): Promise<{ pic: Picture | null; got: { n: Need; imgs: Record<string, Picture | null>; colors?: HeldLayers['colors'] }[]; whole: boolean } | null> {
  const want = needs.filter(n => { const l = have?.layers.get(n.key); return (!l || l.ahead) && (!n.optional || !!castFiles(s, h, n, frame)) })
  const [pic, ...layers] = await Promise.all([
    have ? null : pictureUrl(s, h, frame).then(u => (u ? decode(u) : null)),
    ...want.map(async n => {
      const f = await filesFor(s, h, n, frame)
      if (!f) return null
      const imgs = Object.fromEntries(await Promise.all(Object.entries(f.files).map(async ([k, p]) => [k, p ? await decode(diskFileUrl(p)) : null] as const)))
      // A file that would not read: the layer is not there, rather than blank.
      if (Object.entries(f.files).some(([k, p]) => p && !imgs[k])) return null
      return { n, imgs, colors: f.colors }
    }),
  ])
  if (!have && !pic) return null
  const got = layers.filter((x): x is NonNullable<typeof x> => !!x)
  return { pic: pic as Picture | null, got, whole: got.length === want.length }
}

function put(e: FxEngine, have: Frame | undefined, r: NonNullable<Awaited<ReturnType<typeof readInto>>>, side: number): Frame {
  let f = have
  if (!f) {
    const up = e.upload(r.pic!, side)
    const pic = e.hold(up)
    e.release(up)
    close(r.pic)
    f = { pic, layers: new Map(), bytes: bytesOf(pic, false) }
    total += f.bytes
  }
  for (const g of r.got) {
    dropLayer(f, g.n.key)
    const { tex, bytes } = upload(e, g.n.optional ? (g.n.slot.endsWith('|foreground') ? 'fore' : 'who') : g.n.job.op, g.imgs, side)
    for (const i of Object.values(g.imgs)) close(i)
    f.layers.set(g.n.key, { tex, bytes, colors: g.colors, slot: g.n.slot })
    f.bytes += bytes
    total += bytes
    // The drawing this card had before: kept until now to show meanwhile; two at most (a dial put back is there at once).
    const same = [...f.layers.entries()].filter(([, l]) => l.slot === g.n.slot)
    for (const [k] of same.slice(0, Math.max(0, same.length - 2))) dropLayer(f, k)
  }
  return f
}

/** Hold a frame: its picture and every drawing the strip needs that is drawn. `at`: the playhead (what is near it
 *  is kept). Resolves 'held' (everything), 'part' (something is not drawn yet), 'full' (no room), or 'no'. */
export async function holdFrame(h: HoldOf, items: ChainItem[], frame: number, at: number): Promise<'held' | 'part' | 'full' | 'no'> {
  const needs = needsOf(h, items), s = shotOf(h)
  if (!needs || !s) return 'no'
  if (heldHas(h, items, frame, true)) return 'held'
  if (!room(s, h, frame, at)) return 'full'
  const r = await readInto(s, h, needs, frame, s.frames.get(frame))
  const e = fx()
  if (!r || !e || e !== engine || shots.get(idOf(h)) !== s) return 'no'
  const have = s.frames.get(frame)
  if (!have && !r.pic) return 'no'
  s.frames.set(frame, put(e, have, r, h.side))
  e.endRun(1400)
  return r.whole ? 'held' : 'part'
}

/** Hold the frame on show at its drawings' own size too. */
export async function holdFine(h: HoldOf, items: ChainItem[], frame: number, still: () => boolean): Promise<boolean> {
  const needs = needsOf(h, items), s = shotOf(h)
  if (!needs || !s) return false
  const have = s.fine?.frame === frame ? s.fine.held : undefined
  if (have && needs.every(n => (n.optional ? have.layers.has(n.key) || !castFiles(s, h, n, frame) : have.layers.has(n.key) && !have.layers.get(n.key)!.ahead))) return true
  const r = await readInto(s, h, needs, frame, have)
  const e = fx()
  if (!r || !e || e !== engine || shots.get(idOf(h)) !== s || !still()) return false
  const now = s.fine?.frame === frame ? s.fine.held : undefined
  if (!now && !r.pic) return false
  if (s.fine && !now) { dropFrame(s.fine.held); s.fine = null }
  s.fine = { frame, held: put(e, now, r, h.drawSide) }
  e.endRun(1400)
  return r.whole
}

/** A frame's file as a data url: how a single picture is handed to the drawing tools. */
async function asData(url: string): Promise<string | null> {
  try {
    const b = new Uint8Array(await (await fetch(url)).arrayBuffer())
    let t = ''
    for (let i = 0; i < b.length; i += 32768) t += String.fromCharCode(...b.subarray(i, i + 32768))
    return `data:image/${b[0] === 0xff ? 'jpeg' : 'png'};base64,${btoa(t)}`
  } catch { return null }
}

/** Make the drawings the frame on show lacks, for that frame alone (seconds), so a moved dial is seen before its
 *  chunk is drawn again. Only what changed: the other drawings are held. True when something came. */
export async function drawAheadOne(h: HoldOf, items: ChainItem[], frame: number, still: () => boolean): Promise<boolean> {
  const needs = needsOf(h, items), s = shotOf(h)
  const f = s?.frames.get(frame)
  if (!needs || !s || !f) return false
  const missing = needs.filter(n => !n.optional && !f.layers.has(n.key))
  // A frame with nothing held for it yet is its chunk's business.
  if (!missing.length || missing.length > 3) return false
  const url = await pictureUrl(s, h, frame)
  const pic = url ? await asData(url) : null
  let any = false
  for (const n of missing) {
    if (!pic || !still()) return any
    const r = await drawOne(n.job, pic)
    if (!r) continue
    const imgs = Object.fromEntries(await Promise.all(Object.entries(r.urls).map(async ([k, u]) => [k, u ? await decode(u) : null] as const)))
    const e = fx()
    if (!e || e !== engine || shots.get(idOf(h)) !== s) return any
    for (const [held, side] of [[s.frames.get(frame), h.side], [s.fine?.frame === frame ? s.fine.held : undefined, h.drawSide]] as const) {
      if (!held || held.layers.has(n.key)) continue
      const { tex, bytes } = upload(e, n.job.op, imgs, side)
      held.layers.set(n.key, { tex, bytes, colors: r.colors, slot: n.slot, ahead: true })
      held.bytes += bytes
      total += bytes
      any = true
    }
    e.endRun(1400)
  }
  return any
}

/** One frame put together from its files without keeping it: a shot being stacked in the background. Null when its
 *  drawings are not all there. */
export async function stackOnce(h: HoldOf, items: ChainItem[], frame: number): Promise<HTMLCanvasElement | null> {
  const needs = needsOf(h, items), s = shotOf(h)
  if (!needs || !s) return null
  // (A long shot is held smaller than its frames are kept: those are put together from the files.)
  const pic = s.frames.get(frame)?.pic
  if (pic && Math.max(pic.w, pic.h) >= Math.min(h.side, Math.max(h.clip.w, h.clip.h)) - 2 && heldHas(h, items, frame, true)) return heldDraw(h, items, frame)
  const r = await readInto(s, h, needs, frame, undefined)
  const e = fx()
  if (!r?.whole || !e || e !== engine) return null
  const f = put(e, undefined, r, h.side)
  try {
    return drawHeld(items, h.drawSide, f.pic, new Map(needs.flatMap(n => { const l = f.layers.get(n.key); return l ? [[n.key, l] as const] : [] })))
  } finally { dropFrame(f) }
}

/** How much is held, for checking. */
export const heldStats = () => ({ mb: Math.round(total / 1048576), shots: [...shots.values()].map(s => ({ frames: s.frames.size, fine: s.fine?.frame ?? null })) })
