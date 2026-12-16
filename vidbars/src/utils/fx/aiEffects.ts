// aiEffects.ts — what effects NEED besides the picture: maps a model or a
// drawing tool makes from the strip's source picture, on the desktop's GPU
// (electron/sketchWorker.cjs runs sketchLook's own tools).
//
// An effect declares them (EffectDef.needs): 'depth' (grey, near = bright),
// 'mask' (the things a Segment card names; white = found) and 'lines' (the
// film outline's four layers). runChain asks for them before it draws:
//
//   - kept by WHAT they are made from — the source picture's stored url,
//     the phrases, the drawing's dials — never by the image a step happens
//     to receive, so stepping a card face, moving a slider after the step
//     or re-running reads them back instead of recomputing;
//   - a bake (a strip's Run, a save, a drag-out) waits for them and runs
//     once; a live preview never waits: the step passes its picture through
//     unchanged, its card says "computing…", and when the result lands
//     `version` ticks so the live strips run again.
//
// Phrases for a mask come from the nearest Segment card at or before the
// step on the strip, else "person".

import { create } from 'zustand'
import type { FxEngine, FxSource, Tex } from './fxEngine'
import type { EffectKind, AuxKind } from './effects'
import { diskFileUrl } from '../diskUrl'

/** The strip step, as aiEffects reads it (chain.ts's effect item). */
export interface AuxStep {
  id: string; effect: EffectKind; params?: Record<string, number>; text?: string
  /** Cards tucked under it on a loop strip (utils/rail side inputs). */
  inputs?: { id: string; effect: EffectKind; params?: Record<string, number>; text?: string }[]
  /** A Combine card: the look rows it lays over its picture. */
  rows?: AuxStep[][]
  /** A Line mix in the look mixer: the film's characters, each with an outline colour of their own. */
  cast?: CastMember[]
  /** A Shading mix in the look mixer: what can stand in front ("huge boulder"), for a strength of its own. */
  fore?: string
}

/** A character with a pencil colour of their own (the film mixer's "poktnife pencil", "hybrid pencil"): who to find,
 *  in words SAM 3 understands ("red mask": what sets the head apart tells people apart best), and the colour (0xRRGGBB). */
export interface CastMember { id: string; name: string; words: string; colour: number }
/** At most this many have a colour of their own in one film (one channel each). */
export const CAST_MOST = 4
/** What finds them: everybody (`_cast`), and each one's words to tell who is who (sam3_server.py one_each). */
export const castObjects = (cast: CastMember[]): Record<string, string[]> => ({
  _cast: ['person'],
  ...Object.fromEntries(cast.slice(0, CAST_MOST).map((c, i) => [`c${i}`, c.words.split(/[,;\n]/).map(x => x.trim()).filter(Boolean)] as const).filter(([, w]) => w.length)),
})
/** The characters whose colours the outline at step i takes. None where a pencil colour was picked for the look or the
 *  shot: that one is meant for all of it. */
const castAt = (steps: AuxStep[], i: number): CastMember[] => {
  let cast: CastMember[] = []
  for (let j = i + 1; j < steps.length && steps[j].effect !== 'filmline'; j++) {
    if (steps[j].effect !== 'linemix') continue
    if ((steps[j].params?.pencil_colour ?? MIX_NEUTRAL.pencil_colour) !== MIX_NEUTRAL.pencil_colour) return []
    if (steps[j].cast?.some(c => c.words.trim())) cast = steps[j].cast!
  }
  return cast
}

/** A Segment card's text: one thing per line, "name: phrase, phrase".
 *  A line with no colon names itself ("dog" finds a dog). */
export function parsePhrases(text: string | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const line of (text ?? '').split(/\r?\n|;/)) {
    const [a, b] = line.includes(':') ? line.split(/:(.*)/s) : [line, line]
    const name = a.trim()
    const phrases = (b ?? '').split(',').map(s => s.trim()).filter(Boolean)
    if (name && phrases.length) out[name] = [...(out[name] ?? []), ...phrases]
  }
  return out
}

/** The film outline is drawn at this long edge whatever the run's size: its
 *  dials are pixel sizes tuned at about this resolution, so a bake shows
 *  the drawing the preview showed (scaled up when bigger). */
export const LINE_SIDE = 1400
/** The film outline's sliders that are the drawing's own dials (sent to the
 *  tool); its other sliders only change how the layers are shown. */
export const LINE_DIALS = ['contour_w', 'detail', 'interior_w', 'rough', 'rough_opacity', 'wobble', 'dry', 'breaks', 'restroke', 'seed', 'boil']
const listed = (words: string) => words.split(/[,;\n]/).map(x => x.trim()).filter(Boolean)
/** What stands right in front of the camera, for the background cards before a Shading mix: its matte, and how strong
 *  this card is in there beside the rest of the background. */
const foreAt = (steps: AuxStep[], i: number): { words: string[]; k: number } | null => {
  const s = steps[i], key = s.effect === 'bghatch' ? 'fore_hatch' : MARK_MIX[s.effect] && Math.round(s.params?.where ?? 0) === 1 ? `fore_${MARK_MIX[s.effect]}` : ''
  if (!key) return null
  const after = steps.slice(i + 1).filter(x => x.effect === 'shademix'), words = listed(after.find(x => x.fore?.trim())?.fore ?? '')
  return words.length ? { words, k: after.reduce((v, x) => v * (x.params?.[key] ?? 1), 1) } : null
}
const inFront = (steps: AuxStep[], i: number, src: string): Req[] => {
  const f = foreAt(steps, i)
  return f ? [{ key: `fore|${src}|${JSON.stringify(f.words)}`, what: 'foreground', optional: true, job: { op: 'segment', objects: { _fore: f.words }, engine: 'sam3' } }] : []
}
/** The matte of what is in front, its edge a little soft. */
export function foreTex(e: FxEngine, imgs: Record<string, FxSource | null | undefined>, side: number): Tex | null {
  if (!imgs.c0) return null
  const up = e.upload(imgs.c0, side), a = e.pass('blur', e.target(up.w, up.h), { src: up, dir: [0.6 / up.w, 0] }), out = e.pass('blur', e.target(up.w, up.h), { src: a, dir: [0, 0.6 / up.h] })
  e.release(up); e.release(a)
  return out
}
const whoIsWho = (cast: CastMember[], src: string): Req[] => {
  if (!cast.length) return []
  const objects = castObjects(cast)
  return [{ key: `who|${src}|${JSON.stringify(objects)}`, what: 'characters', optional: true, job: { op: 'segment', objects, engine: 'sam3' } }]
}
/** One frame's mattes of the characters, by channel (c0, c1...), out of what the finder gave. */
const whoFiles = (objects: Record<string, string[]> | undefined, j: number): Record<string, string> =>
  Object.fromEntries(Object.entries(objects ?? {}).filter(([n]) => /^c\d$/.test(n)).map(([n, f]) => [n, f[j]]))
/** The characters' mattes as one picture: whose outline each place is, softly, the nearest of them (the film mixer's
 *  owner_weight). Small: it only says who. */
export function castTex(e: FxEngine, imgs: Record<string, FxSource | null | undefined>): Tex | null {
  const up = [0, 1, 2, 3].map(i => { const m = imgs[`c${i}`]; return m ? e.upload(m, 480) : null })
  const like = up.find(t => t)
  if (!like) return null
  const none = e.pass('grade', e.target(4, 4), { src: like, exposure: -24, contrast: 1, saturation: 0, tint: [1, 1, 1], tintAmt: 0 })
  const all = e.pass('whoPack', e.target(like.w, like.h), { m0: up[0] ?? none, m1: up[1] ?? none, m2: up[2] ?? none, m3: up[3] ?? none })
  const blur = (from: Tex, s: number, times: number) => {
    let cur = e.pass('copy', e.target(from.w, from.h, true), { src: from })
    for (let i = 0; i < times; i++) {
      const a = e.pass('blur', e.target(cur.w, cur.h, true), { src: cur, dir: [(s * (i + 1)) / cur.w, 0] })
      e.release(cur)
      cur = e.pass('blur', e.target(a.w, a.h, true), { src: a, dir: [0, (s * (i + 1)) / a.h] })
      e.release(a)
    }
    return cur
  }
  const near = blur(all, 1, 2), far = blur(near, 4, 3)
  const out = e.pass('whoNear', e.target(all.w, all.h), { src: all, near, far })
  for (const t of [...up, none, all, near, far]) e.release(t)
  return out
}

/** The hatch cards' sliders that are their look's own dials. */
export const HATCH_DIALS: Partial<Record<EffectKind, string[]>> = {
  formhatch: ['spacing', 'weight', 'angle', 'wrap', 'tone1', 'dark_lum', 'default.cross', 'default.light', 'light_az', 'stroke_px', 'seed', 'boil'],
  bghatch: ['spacing', 'weight', 'opacity', 'far_opacity', 'far_cut', 'paint_hi', 'cross', 'pencil', 'stroke_px', 'seed', 'boil'],
}
/** The drawing-look cards: which sketchLook look each runs (electron
 *  sketch_server.py LOOKS) and whether it draws the background (its subject
 *  then optional). Every slider but Show and Strength is the look's dial. */
export const LOOK_OF: Partial<Record<EffectKind, { look: string; background?: boolean }>> = {
  painthatch: { look: 'hatch' }, filmcel: { look: 'cel' }, boilink: { look: 'boil' }, misreg: { look: 'misreg' },
  construction: { look: 'construction' }, relight: { look: 'relight' }, formlight: { look: 'formlight' },
  bglayout: { look: 'bg_layout', background: true }, bgwash: { look: 'bg_tonewash', background: true },
  // Subject optional: with no Segment card the worker takes the whole picture
  // as the figure or the background, as the card's Where says.
  stipple: { look: 'stipple', background: true }, halftoneshade: { look: 'halftone', background: true },
}
/** The mark cards Shading mix also mixes (their strength), by its slider. */
const MARK_MIX: Partial<Record<EffectKind, string>> = { stipple: 'stipple', halftoneshade: 'halftone' }
const LIVE_ONLY = new Set(['show', 'strength'])
/** Look dials whose card default differs from the film tool's own, so they
 *  are sent even when the slider was never moved. */
const CARD_DIALS: Partial<Record<EffectKind, Record<string, number>>> = { relight: { respect: 0.3, key: 0.4, shadow: 0.6 } }
// 'follow': a normal layer whose colour the look took from the picture (a
// deepened local colour): laid on another picture, it takes that one's.
const BLEND = { normal: 0, multiply: 1, screen: 2, add: 3, hardlight: 4, follow: 5 } as Record<string, number>
/** A Shading mix card's values that change nothing (the look mixer's
 *  neutral: mixer_bake.py NEUTRAL, for the hatch layers). */
export const SHADE_NEUTRAL: Record<string, number> = { hatch: 1, bg: 1, hatch_weight: 1, bg_weight: 1, hatch_dark: 0, bg_dark: 0, light: 1, stipple: 1, halftone: 1, fore_hatch: 1, fore_stipple: 1, fore_halftone: 1 }
/** A Line mix card's values that change nothing. */
export const MIX_NEUTRAL: Record<string, number> = { strength: 1, outline: 1, outline_size: 0, inside: 1, pencil_colour: 0xc8402a, ink_colour: 0x0d0b0a, pencil: 1, ink: 1, weight: 1, dark: 0, tint: 0, tint_value: 0.45, light: 1 }

export interface LineColors { ink: string; paper: string; pencil: string; graphite: string; pencil_tint: number }

type Kept =
  | { imgs: Record<string, HTMLImageElement | null>; colors?: LineColors; scales?: Record<string, number> }
  | { error: string }

/** A Segment card's scale settings (the film's tools_scale/scale.py): the
 *  size a subject is drawn at as tuned (Reference size, px), the smallest
 *  scale, and per thing it found a "partly in view" factor (only part of it
 *  shows: it is this many times bigger) and a fixed scale (0 = measured). */
export interface ScaleSettings { ref?: number; lo?: number; view: Record<string, number>; fixed: Record<string, number> }
function scaleOf(seg: AuxStep | undefined): ScaleSettings | undefined {
  if (!seg) return undefined
  const p = seg.params ?? {}
  const pick = (pre: string) => Object.fromEntries(Object.entries(p).filter(([k, v]) => k.startsWith(pre) && typeof v === 'number').map(([k, v]) => [k.slice(pre.length), v]))
  const view = Object.fromEntries(Object.entries(pick('view:')).filter(([, v]) => v !== 1))
  const fixed = Object.fromEntries(Object.entries(pick('scale:')).filter(([, v]) => v > 0))
  return { ...(typeof p.ref === 'number' ? { ref: p.ref } : {}), ...(typeof p.lo === 'number' ? { lo: p.lo } : {}), view, fixed }
}

/** The long edge this pass draws at (prepareAux sets it per picture): the
 *  live preview's, or a bake's own size when the picture is bigger. */
let drawSide = 1400

interface Req {
  key: string; what: string
  /** A live preview's ask: the card and picture it is for. A newer ask for
   *  the same slot replaces one still waiting, and while it is being made
   *  the slot's last result goes on showing. */
  slot?: string
  /** A Combine card's mask for look row `row` (0 = the first look row). */
  row?: number
  /** The Segment card this mask is (its card shows what it found). */
  segId?: string
  /** Asked only so that Segment card learns what it found (a drawing card's input). */
  quiet?: boolean
  /** Who is who, for their outline colours: not a drawing. The picture shows without it until it is found. */
  optional?: boolean
  job: { op: 'depth' | 'segment' | 'lines' | 'formhatch' | 'bghatch' | 'look'; look?: string; whole?: boolean; objects?: Record<string, string[]>; dials?: Record<string, number>; side?: number; engine?: Engine; scale?: ScaleSettings }
}
/** What finds the things a Segment card names: SAM 3 (descriptive phrases,
 *  every instance, tracked through a sequence) or Grounding DINO + SAM2. */
type Engine = 'sam3' | 'dino'
const engineOf = (s: AuxStep | undefined): Engine => (s?.params?.engine ?? 0) >= 0.5 ? 'dino' : 'sam3'

// Results by what they are made from; a few dozen pictures' worth.
const kept = new Map<string, Kept>()
const asked = new Map<string, Promise<void>>()
/** Per slot, the key of the result it showed last (shown while a newer one is made). */
const lastShown = new Map<string, string>()

// The worker draws one thing at a time. What waits here is the page's own
// line for it: a live preview's ask that a newer one has replaced (a slider
// moved on) is taken out before it starts, so the worker never draws a
// value nobody is looking at any more. `firm`: a Run, a save or a clip is
// waiting on it; it is never taken out.
// Two lines, as the desktop app has two drawing workers: `clip` for a clip's
// chunks (minutes of drawing each) and `live` for single pictures (seconds),
// so a still or a frame picked to look at never waits behind a shot being
// drawn ahead.
interface Job { key: string; slot?: string; owner?: string; firm: boolean; lane?: 'clip' | 'live'; run: () => Promise<void>; done: () => void }
const waiting: Job[] = []
const running: { clip: Job | null; live: Job | null } = { clip: null, live: null }

/** The cards with something waiting or being made (their faces show it). */
function publishBusy() {
  const busy: Record<string, 'drawing' | 'waiting'> = {}
  // Waiting first, so a card with one ask being made and another in line reads as drawing.
  for (const j of waiting) if (j.owner) busy[j.owner] = 'waiting'
  for (const j of [running.clip, running.live]) if (j?.owner) busy[j.owner] = 'drawing'
  const was = useAuxStore.getState().busy
  const a = Object.keys(busy), b = Object.keys(was)
  if (a.length !== b.length || a.some(k => was[k] !== busy[k])) useAuxStore.setState({ busy })
}

function pump() {
  for (const lane of ['clip', 'live'] as const) {
    if (running[lane]) continue
    const at = waiting.findIndex(w => (w.lane ?? 'live') === lane)
    if (at < 0) continue
    const j = waiting.splice(at, 1)[0]
    running[lane] = j
    // (Started a tick later: an ask is still being set up when it is first in line.)
    void Promise.resolve().then(() => j.run()).catch(() => {}).finally(() => { running[lane] = null; j.done(); pump() })
  }
  publishBusy()
}

function enqueue(job: Omit<Job, 'done'>): Promise<void> {
  return new Promise<void>(resolve => {
    if (job.slot) for (let n = waiting.length - 1; n >= 0; n--) {
      const w = waiting[n]
      if (w.slot !== job.slot || w.firm || w.key === job.key) continue
      waiting.splice(n, 1)
      asked.delete(w.key)
      w.done()
    }
    waiting.push({ ...job, done: resolve })
    pump()
    publishBusy()
  })
}

/** A clip being baked (utils/fx/clipRun): one chunk of its frames, which
 *  the worker draws as ONE sequence (so boil, optical flow, temporal
 *  steadying and SAM 3's tracking see the motion), its results kept per
 *  frame as the worker's files and decoded a frame at a time. `urls`: each
 *  frame's url → its place in the chunk; `total`: the clip's frame count. */
interface ClipChunk { id: string; start: number; count: number; total: number; urls: Map<string, number> }
let chunk: ClipChunk | null = null
type ChunkKept = { files: Record<string, string>; colors?: LineColors; scales?: Record<string, number> } | { error: string }
const chunkFiles = new Map<string, ChunkKept>()
/** The decoded results of the frame drawn last: they go when the next one is. */
let shown: string[] = []
/** What failed for the chunk, if anything ('outline: CUDA out of memory'). */
let chunkFailed: string | null = null
/** Why the chunk being baked has no drawing (a bake must not quietly pass
 *  its frames through), or null. */
export const clipChunkError = () => chunkFailed

/** Start (or, with null, end) baking a clip's chunk: runChain on one of its
 *  frames' urls then reads that frame's results from the chunk's. */
export function setClipChunk(c: { id: string; start: number; count: number; total: number; urls: string[] } | null) {
  chunk = c ? { ...c, urls: new Map(c.urls.map((u, i) => [u, i])) } : null
  chunkFiles.clear()
  chunkFailed = null
  for (const k of shown) kept.delete(k)
  shown = []
}

/** Per step: what its card should say ('' = nothing), and a counter that
 *  ticks whenever a result lands (live strips re-run on it). */
export const useAuxStore = create<{ version: number; byStep: Record<string, string>; subjects: Record<string, Record<string, number>>
  /** The cards the worker is drawing for, or that wait their turn (by step id). */
  busy: Record<string, 'drawing' | 'waiting'>
  /** Per step, what kind of thing its line says: the card cannot work until
   *  something is added ('need'), or its drawing failed ('error'). */
  tone: Record<string, Tone> }>(() => ({ version: 0, byStep: {}, subjects: {}, busy: {}, tone: {} }))
export type Tone = '' | 'need' | 'error'

/** What a Segment card found, and each thing's measured scale on screen. */
function setSubjects(segId: string, scales: Record<string, number>) {
  const s = useAuxStore.getState()
  if (JSON.stringify(s.subjects[segId] ?? {}) !== JSON.stringify(scales)) useAuxStore.setState({ subjects: { ...s.subjects, [segId]: scales } })
}

function say(stepId: string, text: string, tone: Tone = '') {
  const s = useAuxStore.getState()
  if ((s.byStep[stepId] ?? '') !== text || (s.tone[stepId] ?? '') !== tone) useAuxStore.setState({ byStep: { ...s.byStep, [stepId]: text }, tone: { ...s.tone, [stepId]: tone } })
}

function keep(key: string, v: Kept) {
  kept.delete(key)
  kept.set(key, v)
  if (kept.size > 32) kept.delete(kept.keys().next().value!)
}

function hash(s: string): string {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return (h >>> 0).toString(36) + s.length.toString(36)
}

const AUX_KINDS = new Set<EffectKind>(['depth', 'segment', 'filmline', 'linemix', 'formhatch', 'bghatch', 'shademix', 'combine',
  ...(Object.keys(LOOK_OF) as EffectKind[])])
export const isAuxKind = (k: EffectKind) => AUX_KINDS.has(k)
/** Cards that read a Segment card's phrases (the things to draw). */
const READS_PHRASES = new Set<EffectKind>(['filmline', 'formhatch', 'bghatch', ...(Object.keys(LOOK_OF) as EffectKind[])])
/** Whether any step on the strip needs a model or tool (so its live result
 *  can change when one lands). */
export const stripNeedsAux = (steps: { kind: string; effect?: EffectKind; inputs?: unknown[] }[]) =>
  steps.some(s => s.kind === 'effect' && !!s.effect && (isAuxKind(s.effect) || !!s.inputs?.length))

/** The Segment card a step reads: one tucked under it (a side input,
 *  utils/rail) first, else the nearest Segment card at or before it. */
function segmentFor(steps: AuxStep[], i: number): AuxStep | undefined {
  const own = steps[i].inputs?.find(x => x.effect === 'segment')
  if (own) return { ...own }
  for (let j = i; j >= 0; j--) if (steps[j].effect === 'segment') return steps[j]
  return undefined
}

function phrasesFor(steps: AuxStep[], i: number): Record<string, string[]> | null {
  const s = segmentFor(steps, i)
  return s ? parsePhrases(s.text) : null
}

/** The engine of the nearest Segment card at or before step i (SAM 3
 *  without one). */
function engineFor(steps: AuxStep[], i: number): Engine {
  return engineOf(segmentFor(steps, i))
}

/** A hatch card at step i: its dials, and the Shading mix cards after it
 *  folded into its strength, line weight, ink darkness and highlights. */
function hatchSetup(steps: AuxStep[], i: number) {
  const s = steps[i], p = s.params ?? {}
  const dials: Record<string, number> = {}
  for (const k of HATCH_DIALS[s.effect] ?? []) if (typeof p[k] === 'number') dials[k] = p[k]
  const bg = s.effect === 'bghatch'
  const mix = { strength: 1, weight: 1, dark: 0, light: 1 }
  for (const x of steps.slice(i + 1)) {
    if (x.effect !== 'shademix') continue
    const m = { ...SHADE_NEUTRAL, ...x.params }
    mix.strength *= bg ? m.bg : m.hatch
    mix.weight *= bg ? m.bg_weight : m.hatch_weight
    mix.dark = Math.max(-1, Math.min(1, mix.dark + (bg ? m.bg_dark : m.hatch_dark)))
    mix.light *= m.light
  }
  return { dials, mix }
}

/** The film outline at step i: its dials, and the Line mix cards after it
 *  (up to the next outline) folded into one set of mix values. */
function lineSetup(steps: AuxStep[], i: number) {
  const p = steps[i].params ?? {}
  const dials: Record<string, number> = {}
  for (const k of LINE_DIALS) if (typeof p[k] === 'number') dials[k] = p[k]
  const mix = { ...MIX_NEUTRAL }
  for (let j = i + 1; j < steps.length && steps[j].effect !== 'filmline'; j++) {
    if (steps[j].effect !== 'linemix') continue
    const m = { ...MIX_NEUTRAL, ...steps[j].params }
    mix.strength *= m.strength; mix.outline *= m.outline; mix.outline_size += m.outline_size; mix.inside *= m.inside;
    for (const c of ['pencil_colour', 'ink_colour']) if (m[c] !== MIX_NEUTRAL[c]) mix[c] = m[c]
    mix.pencil *= m.pencil; mix.ink *= m.ink; mix.weight *= m.weight
    mix.dark = Math.max(-1, Math.min(1, mix.dark + m.dark)); if (m.tint >= mix.tint) mix.tint_value = m.tint_value
    mix.tint = Math.max(mix.tint, m.tint); mix.light *= m.light
  }
  return { dials, mix }
}

/** A drawing card's Segment input, asked for as a mask too: the drawing
 *  segments by itself (the worker shares the result), and this is how the
 *  Segment card learns what it found and how big each thing is. */
function inputMask(steps: AuxStep[], i: number, src: string): Req[] {
  const x = steps[i].inputs?.find(y => y.effect === 'segment')
  const objects = x ? parsePhrases(x.text) : {}
  if (!x || !Object.keys(objects).length) return []
  const engine = engineOf(x), scale = scaleOf(x)
  return [{ key: `mask|${src}|${JSON.stringify(objects)}|${engine}|${JSON.stringify(scale)}`, what: 'mask', quiet: true, segId: x.id, job: { op: 'segment', objects, engine, scale } }]
}

/** What step i asks for, for the source with this url. [] = nothing, null =
 *  it cannot run (its card says why). */
function requests(steps: AuxStep[], i: number, url: string): Req[] | null {
  const s = steps[i], src = hash(url)
  // A plain effect or a blend fed by side inputs: their maps (runChain uses
  // them as the blend's second image, or the mask the effect is limited to).
  if (!isAuxKind(s.effect)) {
    const out: Req[] = []
    for (const x of s.inputs ?? []) {
      if (x.effect === 'depth' && !out.some(r => r.what === 'depth')) out.push({ key: `depth|${src}`, what: 'depth', job: { op: 'depth' } })
      if (x.effect === 'segment' && !out.some(r => r.what === 'mask')) {
        const objects = parsePhrases(x.text)
        if (!Object.keys(objects).length) { say(s.id, 'Name something on the Segment card under it', 'need'); return null }
        const engine = engineOf(x), scale = scaleOf(x)
        out.push({ key: `mask|${src}|${JSON.stringify(objects)}|${engine}|${JSON.stringify(scale)}`, what: 'mask', segId: x.id, job: { op: 'segment', objects, engine, scale } })
      }
    }
    return out
  }
  if (s.effect === 'depth') return [{ key: `depth|${src}`, what: 'depth', job: { op: 'depth' } }]
  if (s.effect === 'segment') {
    const objects = parsePhrases(s.text)
    if (!Object.keys(objects).length) { say(s.id, 'Name something to find', 'need'); return null }
    const engine = engineOf(s), scale = scaleOf(s)
    return [{ key: `mask|${src}|${JSON.stringify(objects)}|${engine}|${JSON.stringify(scale)}`, what: 'mask', segId: s.id, job: { op: 'segment', objects, engine, scale } }]
  }
  if (s.effect === 'formhatch' || s.effect === 'bghatch') {
    // The figure hatch needs the things to hatch ("person" without a
    // Segment card); the background's subject is optional: without a
    // Segment card the whole picture is background.
    // No Segment card: the figure hatch takes the whole picture as its subject.
    const objects = phrasesFor(steps, i) ?? undefined
    const whole = s.effect === 'formhatch' && !objects
    const { dials } = hatchSetup(steps, i)
    const engine = engineFor(steps, i)
    const seg = segmentFor(steps, i), scale = objects ? scaleOf(seg) : undefined
    // The Segment card's "Spacing follows scale": look_formhatch's hatch_scale.
    if (s.effect === 'formhatch' && typeof seg?.params?.spacing_follow === 'number') dials.hatch_scale = seg.params.spacing_follow
    // The film's tool gives a subject that is dark overall (dark hair, dark
    // clothes) no hatching at all, as it would a black rifle. A card hatches
    // what it is given: how dark a colour may be is its own slider (dark_lum).
    if (s.effect === 'formhatch') dials.dark_elem = 0
    return [{ key: `${s.effect}|${src}|${JSON.stringify(objects ?? null)}|${whole ? 'whole' : engine}|${JSON.stringify(dials)}|${JSON.stringify(scale)}|${drawSide}`,
      what: s.effect === 'formhatch' ? 'hatching' : 'background hatching',
      job: { op: s.effect, objects, whole, dials, side: drawSide, engine, scale } }, ...inputMask(steps, i, src), ...inFront(steps, i, src)]
  }
  const lk = LOOK_OF[s.effect]
  if (lk) {
    // No Segment card: a subject look draws on the whole picture; a
    // background look treats it all as background.
    const objects = phrasesFor(steps, i) ?? undefined
    const whole = !lk.background && !objects
    const dials: Record<string, number> = { ...(CARD_DIALS[s.effect] ?? {}) }
    for (const [k, v] of Object.entries(s.params ?? {})) if (!LIVE_ONLY.has(k) && typeof v === 'number') dials[k] = v
    const engine = engineFor(steps, i)
    return [{ key: `look|${lk.look}|${src}|${JSON.stringify(objects ?? null)}|${whole ? 'whole' : engine}|${JSON.stringify(dials)}|${drawSide}`,
      what: 'drawing', job: { op: 'look', look: lk.look, objects, whole, dials, side: drawSide, engine } }, ...inputMask(steps, i, src), ...inFront(steps, i, src)]
  }
  // A mix card changes how its drawing card mixes its layers, AT the
  // drawing card: whatever lies between the two then works on the re-mixed
  // drawing, as if the drawing had been made that way. Its note says which
  // drawing it mixes.
  // Combine: each look row's mask, from the Segment card in that row (or one
  // tucked under a card of it). A row with none covers the whole picture.
  if (s.effect === 'combine') {
    const rows = s.rows ?? []
    if (!rows.length) { say(s.id, 'Add a look row under the strip', 'need'); return [] }
    say(s.id, `Combines ${rows.length} look row${rows.length > 1 ? 's' : ''}`)
    const out: Req[] = []
    rows.forEach((row, k) => {
      const seg = row.find(x => x.effect === 'segment') ?? row.flatMap(x => x.inputs ?? []).find(x => x.effect === 'segment')
      const objects = seg ? parsePhrases(seg.text) : {}
      if (!Object.keys(objects).length) return
      const engine = engineOf(seg as AuxStep)
      out.push({ key: `mask|${src}|${JSON.stringify(objects)}|${engine}`, what: 'mask', row: k, job: { op: 'segment', objects, engine } })
    })
    return out
  }
  if (s.effect === 'shademix') {
    const n = steps.slice(0, i).filter(x => x.effect === 'formhatch' || x.effect === 'bghatch' || !!MARK_MIX[x.effect]).length
    say(s.id, n ? `Mixes the ${n > 1 ? `${n} shading cards` : 'shading card'} before it` : 'Put a hatch, Stipple or Halftone card before it', n ? '' : 'need')
    return n ? [] : null
  }
  if (s.effect === 'filmline') {
    // No Segment card: the outline draws on the whole picture.
    const objects = phrasesFor(steps, i) ?? undefined
    const { dials } = lineSetup(steps, i)
    const engine = engineFor(steps, i)
    const scale = objects ? scaleOf(segmentFor(steps, i)) : undefined
    return [{ key: `lines|${src}|${JSON.stringify(objects ?? null)}|${objects ? engine : 'whole'}|${JSON.stringify(dials)}|${JSON.stringify(scale)}|${drawSide}`, what: 'outline',
      job: { op: 'lines', objects, whole: !objects, dials, side: drawSide, engine, scale } }, ...inputMask(steps, i, src), ...whoIsWho(castAt(steps, i), src)]
  }
  if (s.effect === 'linemix') {
    let j = i - 1
    while (j >= 0 && steps[j].effect !== 'filmline') j--
    say(s.id, j < 0 ? 'Put a Film outline before it' : `Mixes the Film outline ${i - j > 1 ? `${i - j} cards back` : 'before it'}`, j < 0 ? 'need' : '')
    return j < 0 ? null : []
  }
  return []
}

const pictures = new WeakMap<HTMLImageElement, string>()
function pictureOf(img: HTMLImageElement): string {
  const hit = pictures.get(img)
  if (hit) return hit
  const k = Math.min(1, 4096 / Math.max(img.naturalWidth, img.naturalHeight))
  const c = document.createElement('canvas')
  c.width = Math.round(img.naturalWidth * k)
  c.height = Math.round(img.naturalHeight * k)
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
  const url = c.toDataURL('image/png')
  pictures.set(img, url)
  return url
}

async function decode(url: string | undefined): Promise<HTMLImageElement | null> {
  if (!url) return null
  // With dozens of layers read at once, decode() refuses some of them although the file is fine (2026-12-15:
  // finished frames came out without their outline, a few at random). Asked again, they decode.
  for (let k = 0; k < 8; k++) {
    if (k) await new Promise(r => setTimeout(r, 25 * 2 ** k))
    const img = new Image()
    img.src = url
    if (await img.decode().then(() => img.naturalWidth > 0, () => false)) return img
  }
  console.warn('[fx] a drawn layer would not open:', url.slice(0, 200))
  return null
}

function ask(r: Req, img: HTMLImageElement, firm: boolean, owner: string): Promise<void> {
  const hit = asked.get(r.key)
  if (hit) {
    if (firm) for (const w of waiting) if (w.key === r.key) w.firm = true
    return hit
  }
  const p: Promise<void> = enqueue({ key: r.key, slot: r.slot, owner, firm, run: async () => {
    try {
      const run = window.vidbarsDesktop?.sketchRun
      if (!run) { keep(r.key, { error: 'Runs in the VidBars desktop app' }); return }
      const res = await run({ ...r.job, frames: [pictureOf(img)] })
      if (res.error) { console.warn(`[fx] ${r.what}:`, res.error, res.log); keep(r.key, { error: res.error }); return }
      if (r.job.op === 'depth') keep(r.key, { imgs: { depth: await decode(res.frames?.[0] as string | undefined) } })
      else if (r.optional) keep(r.key, { imgs: Object.fromEntries(await Promise.all(Object.entries(whoFiles(res.objects as Record<string, string[]> | undefined, 0)).map(async ([n, u]) => [n, await decode(u)] as const))) })
      else if (r.job.op === 'segment') keep(r.key, { imgs: { mask: await decode(res.objects?.figure?.[0]) }, scales: (res as { scales?: Record<string, number> }).scales })
      else {
        // A drawing: its layers by name (lines: outline, inside, paper,
        // pencil; formhatch: a k b h; bghatch: a k p).
        const f = (res.frames?.[0] ?? {}) as Record<string, string>
        const imgs = Object.fromEntries(await Promise.all(Object.entries(f).map(async ([n, u]) => [n, await decode(u)] as const)))
        keep(r.key, { imgs, colors: res.colors as unknown as LineColors })
      }
    } catch (err) {
      keep(r.key, { error: String((err as Error)?.message ?? err) })
    } finally {
      if (asked.get(r.key) === p) asked.delete(r.key)
      useAuxStore.setState(s => ({ version: s.version + 1 }))
    }
  } })
  asked.set(r.key, p)
  return p
}

/** A frame of the chunk (its key ends #frame): its result, from the chunk's (asked once for the
 *  whole chunk, under the key without the frame). */
function askChunk(r: Req, stepId: string): Promise<void> {
  const c = chunk!
  const whole = r.key.slice(0, r.key.lastIndexOf('#'))
  const all = (v: ChunkKept) => {
    if ('error' in v) chunkFailed ??= `${r.what}: ${v.error}`
    for (let j = 0; j < c.count; j++) chunkFiles.set(`${whole}#${j}`, v)
  }
  let p = chunkFiles.has(r.key) ? Promise.resolve() : asked.get(whole)
  if (!p) {
    type Res = Awaited<ReturnType<NonNullable<NonNullable<typeof window.vidbarsDesktop>['sketchRun']>>>
    const take = (res: Res) => {
      if (res.error) { console.warn(`[fx] ${r.what}:`, res.error, res.log); all({ error: res.error }); return }
      const scales = (res as { scales?: Record<string, number> }).scales
      for (let j = 0; j < c.count; j++) {
        const files: Record<string, string> = r.job.op === 'depth' ? { depth: res.frames?.[j] as string }
          : r.optional ? whoFiles(res.objects as Record<string, string[]> | undefined, j)
          : r.job.op === 'segment' ? { mask: res.objects?.figure?.[j] as string }
          : (res.frames?.[j] ?? {}) as Record<string, string>
        chunkFiles.set(`${whole}#${j}`, { files, colors: res.colors as unknown as LineColors, scales })
      }
    }
    const job = { ...r.job, frames: [], clip: { id: c.id, start: c.start, count: c.count } }
    p = (async () => {
      const run = window.vidbarsDesktop?.sketchRun
      if (!run) { all({ error: 'Runs in the VidBars desktop app' }); return }
      // What is already drawn is read at once, without a place in the line.
      const kept_ = await run({ ...job, peekOnly: true } as typeof job).catch(() => null) as (Res & { miss?: boolean }) | null
      if (kept_ && !kept_.miss && !kept_.error) { take(kept_); return }
      await enqueue({ key: whole, owner: stepId, firm: true, lane: 'clip', run: async () => {
        say(stepId, `Drawing frames ${c.start + 1}–${c.start + c.count} of ${c.total}…`)
        const res = await run(job)
        say(stepId, '')
        take(res)
      } })
    })().catch(err => all({ error: String(err?.message ?? err) }))
    asked.set(whole, p)
    void p.finally(() => asked.delete(whole))
  }
  return p.then(async () => {
    const k = chunkFiles.get(r.key)
    // (An error goes with the frame, as a drawing does: kept on, the chunk's next try took this frame for asked,
    // was never told it had failed, and passed the bare picture on as a finished frame.)
    if (!k || 'error' in k) { keep(r.key, k ?? { error: 'nothing came back for this frame' }); shown.push(r.key); return }
    const imgs = Object.fromEntries(await Promise.all(Object.entries(k.files)
      .map(async ([n, p_]) => [n, p_ ? await decode(diskFileUrl(p_)) : null] as const)))
    // A layer that is there but will not open is a failure, never a frame without that layer.
    const lost = Object.entries(k.files).find(([n, p_]) => p_ && !imgs[n])
    if (lost) {
      chunkFailed ??= `${r.what}: its ${lost[0]} layer would not open`
      keep(r.key, { error: `its ${lost[0]} layer would not open` }); shown.push(r.key); return
    }
    keep(r.key, { imgs, colors: k.colors, scales: k.scales })
    shown.push(r.key)
  })
}

/** Have the drawing tools draw everything a clip's chunk needs, WITHOUT the
 *  chunk being the one the page is putting together (setClipChunk): a shot
 *  drawn ahead waits here, off the clip lane, so another shot's frames can be
 *  put together meanwhile. What it draws is kept by the worker; the chunk's
 *  own pass then reads it at once. `natural`: the clip's long edge. */
const warming = new Map<string, { p: Promise<void>; wanted: (() => boolean)[] }>()
export function warmAux(steps: AuxStep[], c: { id: string; start: number; count: number }, natural: number, side: number,
  /** Still needed? Asked when a drawing's turn comes: one nobody needs any more (the dial moved on) is not made. */
  wanted: () => boolean = () => true): Promise<void> {
  const run = window.vidbarsDesktop?.sketchRun
  if (!run) return Promise.resolve()
  drawSide = Math.max(LINE_SIDE, Math.min(side, natural, 4096))
  const base = `clip:${c.id}:${c.start}:${c.count}`
  const jobs: Promise<void>[] = []
  const seen = new Set<string>()
  for (let i = 0; i < steps.length; i++) {
    if (!isAuxKind(steps[i].effect) && !steps[i].inputs?.length) continue
    for (const r of requests(steps, i, base) ?? []) {
      if (seen.has(r.key)) continue
      seen.add(r.key)
      const key = `warm|${r.key}`
      let w = warming.get(key)
      if (w) w.wanted.push(wanted)
      else {
        const asks = [wanted]
        const job = { ...r.job, frames: [], clip: { id: c.id, start: c.start, count: c.count } }
        const owner = steps[i].id
        const p = (async () => {
          const kept_ = await run({ ...job, peekOnly: true } as typeof job).catch(() => null) as { miss?: boolean; error?: string } | null
          if (kept_ && !kept_.miss && !kept_.error) return
          await enqueue({ key, owner, firm: true, lane: 'clip', run: async () => { if (asks.some(f => f())) await run(job).catch(() => null) } })
        })().finally(() => warming.delete(key))
        w = { p, wanted: asks }
        warming.set(key, w)
      }
      jobs.push(w.p)
    }
  }
  return Promise.all(jobs).then(() => undefined)
}

/** What the drawing tools must draw for a strip, as one string: the same string means a change only
 *  lays the kept drawings over the picture again (a mix slider), another means new drawings. */
export function drawingsOf(steps: AuxStep[]): string {
  const was = drawSide
  drawSide = 0
  try {
    return steps.map((s, i) => (!isAuxKind(s.effect) && !s.inputs?.length ? '' : (requests(steps, i, '') ?? []).filter(r => !r.optional).map(r => r.key).join(' '))).join('\n')
  } finally { drawSide = was }
}
/** Whether moving this slider has the tools draw again (else it changes the picture at once). */
export function dialRedraws(kind: EffectKind, key: string): boolean {
  if (kind === 'filmline') return LINE_DIALS.includes(key)
  if (kind === 'formhatch' || kind === 'bghatch') return !!HATCH_DIALS[kind]?.includes(key)
  if (kind === 'segment') return ['engine', 'ref', 'lo', 'spacing_follow'].includes(key) || /^(view|scale):/.test(key)
  return !!LOOK_OF[kind] && !LIVE_ONLY.has(key)
}

/** The needs of every step for every source, gathered before drawing. */
export interface AuxPlan { reqs: Map<string, Req[] | null>; pending: Promise<void>[]
  /** The layers are these, already on the GPU (heldFrames.ts), by request key: nothing is asked for. */
  held?: Map<string, HeldLayers> }
/** One drawing's layers for one frame, held on the GPU. */
export interface HeldLayers { tex: Record<string, Tex>; colors?: LineColors }
/** Whether a layer is only read as a strength (its red): it can be held in one channel. */
export const greyLayer = (op: string, name: string): boolean =>
  op === 'lines' || (op === 'formhatch' && (name === 'a' || name === 'b')) || (op === 'bghatch' && (name === 'a' || name === 'p')) || (op === 'look' && /^a\d/.test(name))

/** The size a clip's drawings are asked for at (as prepareAux and warmAux set it). */
export const clipDrawSide = (natural: number, side: number): number => Math.max(LINE_SIDE, Math.min(side, natural, 4096))
/** What a strip needs drawn, for compositing from held layers: per step as auxFor reads it, and each drawing once,
 *  with the slot (card and kind) it fills. The keys do not name a clip or a frame: whoever holds them does. */
export function heldRequests(steps: AuxStep[], side: number): { reqs: Map<string, Req[] | null>; list: { key: string; slot: string; optional?: boolean; job: Req['job'] }[] } {
  const was = drawSide
  drawSide = side
  try {
    const reqs = new Map<string, Req[] | null>(), list = new Map<string, { key: string; slot: string; optional?: boolean; job: Req['job'] }>()
    for (let i = 0; i < steps.length; i++) {
      if (!isAuxKind(steps[i].effect) && !steps[i].inputs?.length) continue
      const rs = requests(steps, i, HELD_URL)
      reqs.set(planKey(i, HELD_URL), rs)
      // (A Segment card that cuts nothing out passes the picture on to the next card: its mask is not looked at.
      // At the end of a strip it IS the picture: the mixer's mask view.)
      if (steps[i].effect === 'segment' && i < steps.length - 1 && !(steps[i].params?.cut ?? 0)) continue
      for (const r of rs ?? []) if (!r.quiet && !list.has(r.key)) list.set(r.key, { key: r.key, slot: `${steps[i].id}|${r.what}`, ...(r.optional ? { optional: true } : {}), job: r.job })
    }
    return { reqs, list: [...list.values()] }
  } finally { drawSide = was }
}
export const HELD_URL = 'held'

/** The files a drawing of a clip's chunk is kept in, per frame, or null when it is not drawn (yet). Never draws. */
export async function keptFiles(job: Req['job'], c: { id: string; start: number; count: number }): Promise<{ files: Record<string, string>[]; colors?: LineColors } | null> {
  const run = window.vidbarsDesktop?.sketchRun
  if (!run) return null
  const res = await run({ ...job, frames: [], clip: c, peekOnly: true } as Parameters<typeof run>[0]).catch(() => null) as (Awaited<ReturnType<typeof run>> & { miss?: boolean }) | null
  if (!res || res.miss || res.error) return null
  const files: Record<string, string>[] = []
  for (let j = 0; j < c.count; j++) {
    files.push(job.op === 'depth' ? { depth: res.frames?.[j] as string }
      : job.op === 'segment' ? { mask: res.objects?.figure?.[j] as string }
      : (res.frames?.[j] ?? {}) as Record<string, string>)
  }
  return { files, colors: res.colors as unknown as LineColors }
}

/** Who is who in a clip's chunk, per frame. Found when it is not kept yet (no drawing: the picture goes on showing
 *  without it). Null when it could not be. */
const finding = new Map<string, Promise<{ files: Record<string, string>[] } | null>>()
export function findCast(job: Req['job'], c: { id: string; start: number; count: number }): Promise<{ files: Record<string, string>[] } | null> {
  const k = `${c.id}|${c.start}|${c.count}|${JSON.stringify(job.objects)}`
  let p = finding.get(k)
  if (!p) {
    const run = window.vidbarsDesktop?.sketchRun
    p = !run ? Promise.resolve(null) : run({ ...job, frames: [], clip: c } as Parameters<typeof run>[0]).then(res => {
      if (res.error) { console.warn('[fx] characters:', res.error); return null }
      return { files: Array.from({ length: c.count }, (_, j) => whoFiles(res.objects as Record<string, string[]> | undefined, j)) }
    }, () => null)
    finding.set(k, p)
    void p.then(r => { if (!r) window.setTimeout(() => finding.delete(k), 60_000); else finding.delete(k) })
  }
  return p
}

/** One frame's drawing made by itself, as a single picture: seconds, where the chunk it belongs to takes minutes.
 *  A look ahead at a moved dial (the chunk's own drawing, made as a sequence, takes its place). */
export async function drawOne(job: Req['job'], picture: string): Promise<{ urls: Record<string, string>; colors?: LineColors } | null> {
  const run = window.vidbarsDesktop?.sketchRun
  if (!run) return null
  const res = await run({ ...job, frames: [picture] }).catch(() => null)
  if (!res || res.error) return null
  const urls = job.op === 'depth' ? { depth: res.frames?.[0] as string } : job.op === 'segment' ? { mask: res.objects?.figure?.[0] as string } : (res.frames?.[0] ?? {}) as Record<string, string>
  return { urls, colors: res.colors as unknown as LineColors }
}
const planKey = (stepIndex: number, url: string) => `${stepIndex} ${url}`

/** Ask for what the strip's steps need. A bake (`wait`) waits for all of
 *  it; a live run only starts what is missing and goes on. */
export async function prepareAux(steps: AuxStep[], sources: { url: string; img: HTMLImageElement | null }[], wait: boolean, side = LINE_SIDE): Promise<AuxPlan> {
  const plan: AuxPlan = { reqs: new Map(), pending: [] }
  for (const { url, img } of sources) {
    if (!img) continue
    // Drawn at the preview's size, or a bake's own when the picture is bigger
    // (the worker scales every pixel-size dial to match): a picture no bigger
    // than the preview's size bakes as the preview draws it.
    drawSide = Math.max(LINE_SIDE, Math.min(side, Math.max(img.naturalWidth, img.naturalHeight), 4096))
    // A frame of the clip being baked: its results come from its chunk's.
    const f = chunk?.urls.get(url)
    if (chunk && f !== undefined) {
      for (const k of shown) kept.delete(k)
      shown = []
      const base = `clip:${chunk.id}:${chunk.start}:${chunk.count}`
      for (let i = 0; i < steps.length; i++) {
        if (!isAuxKind(steps[i].effect) && !steps[i].inputs?.length) continue
        const rs = requests(steps, i, base)?.map(r => ({ ...r, key: `${r.key}#${f}` })) ?? null
        plan.reqs.set(planKey(i, url), rs)
        for (const r of rs ?? []) if (!kept.has(r.key)) plan.pending.push(askChunk(r, steps[i].id))
      }
      continue
    }
    for (let i = 0; i < steps.length; i++) {
      if (!isAuxKind(steps[i].effect) && !steps[i].inputs?.length) continue
      const rs = requests(steps, i, url)
      // A live preview: each ask stands for its card's drawing of this picture.
      if (!wait) for (const r of rs ?? []) r.slot = `${steps[i].id}|${r.what}|${r.row ?? ''}|${hash(url)}`
      plan.reqs.set(planKey(i, url), rs)
      for (const r of rs ?? []) if (!kept.has(r.key)) plan.pending.push(ask(r, img, wait, steps[i].id))
    }
  }
  if (wait) await Promise.all(plan.pending)
  return plan
}

/** The source's own map at the working image's size. */
function fit(e: FxEngine, img: HTMLImageElement, like: Tex): Tex {
  const up = e.upload(img, Math.max(like.w, like.h))
  if (up.w === like.w && up.h === like.h) return up
  const out = e.scaled(up, like.w, like.h)
  e.release(up)
  return out
}

const black = (e: FxEngine, like: Tex) =>
  e.pass('grade', e.target(like.w, like.h), { src: like, exposure: -24, contrast: 1, saturation: 0, tint: [1, 1, 1], tintAmt: 0 })

/** What step i receives besides its picture, as textures the size of
 *  `cur` — or null while something is missing (the step then passes the
 *  picture through). Release with releaseAux. */
export function auxFor(e: FxEngine, plan: AuxPlan, steps: AuxStep[], i: number, url: string, cur: Tex, picture?: Tex): Aux | null {
  const s = steps[i]
  const rs = plan.reqs.get(planKey(i, url))
  if (rs === undefined) return {}
  if (rs === null) return null
  const aux: Aux = {}
  let pending = false
  for (const r of rs) {
    const held = plan.held?.get(r.key)
    // Composited from held layers: what is not among them is left out, and nothing is asked for.
    if (plan.held && r.quiet) continue
    if (plan.held && !held && r.optional) continue
    if (plan.held && !held) { releaseAux(e, aux); return null }
    let k: Kept | undefined = held ? { imgs: {}, colors: held.colors } : kept.get(r.key)
    if (held) { /* nothing to keep in order */ }
    else if (k) {
      // Used: it is not the one to go when the kept results are full.
      kept.delete(r.key)
      kept.set(r.key, k)
      if (r.slot && !('error' in k)) lastShown.set(r.slot, r.key)
    } else {
      // Being made: the card's last drawing goes on showing until it lands
      // (the picture never drops back to having none while a slider moves).
      const old = r.slot ? kept.get(lastShown.get(r.slot) ?? '') : undefined
      say(s.id, `Computing ${r.what}…`)
      if (r.optional && (!old || 'error' in old)) continue
      if (!old || 'error' in old) { releaseAux(e, aux); return null }
      k = old
      pending = true
    }
    if (!k) return null
    if ('error' in k) { say(s.id, `${r.what[0].toUpperCase()}${r.what.slice(1)}: ${k.error}`, 'error'); releaseAux(e, aux); return null }
    const imgs = k.imgs
    if (r.what === 'foreground') {
      const t = held ? held.tex.fore : foreTex(e, imgs, Math.max(cur.w, cur.h)), f = foreAt(steps, i)
      if (t && f) { aux.fore = { tex: t, k: f.k } } else if (t) e.release(t)
      continue
    }
    if (r.optional) {
      const who = held ? held.tex.who : castTex(e, imgs)
      if (who && aux.lines) { aux.lines.who = who; aux.lines.cast = castAt(steps, i).slice(0, CAST_MOST).map(c => c.colour) }
      else if (who) e.release(who)
      continue
    }
    const tex = (n: string) => (held ? held.tex[n] ?? black(e, cur) : imgs[n] ? fit(e, imgs[n]!, cur) : black(e, cur))
    if (r.row !== undefined) { (aux.rowMasks ??= [])[r.row] = tex('mask'); continue }
    if (r.segId && k.scales) setSubjects(r.segId, k.scales)
    if (r.quiet) continue
    if (r.what === 'depth') aux.depth = tex('depth')
    else if (r.what === 'mask') {
      aux.mask = tex('mask')
      // A Segment card a Film outline after it reads names what to outline:
      // its own mask is not the picture that outline should draw on.
      const next = steps.slice(i + 1).find(x => x.effect === 'segment' || READS_PHRASES.has(x.effect))
      aux.namesForLines = !!next && next.effect !== 'segment'
    }
    else if (r.job.op === 'look') {
      const modes = ((k.colors as unknown as { modes?: string[] } | undefined)?.modes ?? [])
      // A Stipple / Halftone card: the Shading mix cards after it scale it.
      const mk = MARK_MIX[s.effect]
      const strength = mk ? steps.slice(i + 1).filter(x => x.effect === 'shademix').reduce((v, x) => v * ({ ...SHADE_NEUTRAL, ...x.params })[mk], 1) : 1
      aux.look = { layers: modes.map((m, n) => ({ c: tex(`c${n}`), a: tex(`a${n}`), mode: BLEND[m] ?? 0 })), picture: picture ?? cur, strength }
    }
    else if (r.job.op === 'formhatch' || r.job.op === 'bghatch') {
      const { mix } = hatchSetup(steps, i)
      aux.hatch = {
        a: tex('a'), k: tex('k'), b: tex('b'), h: tex('h'), p: tex('p'),
        pencil: (k.colors as unknown as { pencil?: string } | undefined)?.pencil ?? 'c8402a', background: r.job.op === 'bghatch', mix,
      }
    }
    else aux.lines = {
      outline: tex('outline'), inside: tex('inside'), paper: tex('paper'), pencil: tex('pencil'),
      colors: k.colors!, mix: lineSetup(steps, i).mix,
    }
  }
  if (!plan.held && !pending && s.effect !== 'linemix' && s.effect !== 'shademix' && s.effect !== 'combine') say(s.id, '')
  return aux
}

export function releaseAux(e: FxEngine, aux: Aux | null) {
  if (!aux) return
  e.release(aux.depth)
  e.release(aux.mask)
  if (aux.fore) e.release(aux.fore.tex)
  if (aux.lines) for (const t of [aux.lines.outline, aux.lines.inside, aux.lines.paper, aux.lines.pencil, aux.lines.who]) e.release(t)
  if (aux.hatch) for (const t of [aux.hatch.a, aux.hatch.k, aux.hatch.b, aux.hatch.h, aux.hatch.p]) e.release(t)
  if (aux.look) for (const l of aux.look.layers) { e.release(l.c); e.release(l.a) }
  if (aux.rowMasks) for (const m of aux.rowMasks) e.release(m)
}

/** What the needs come to, handed to an effect's run. */
export interface Aux {
  depth?: Tex
  mask?: Tex
  /** A background card: what stands in front of the rest, and the card's strength there as a share of its own. */
  fore?: { tex: Tex; k: number }
  /** A Combine card: each look row's mask (undefined: the row has none). */
  rowMasks?: (Tex | undefined)[]
  /** The mask's phrases are what a later drawing card (outline, hatch) finds. */
  namesForLines?: boolean
  lines?: { outline: Tex; inside: Tex; paper: Tex; pencil: Tex; colors: LineColors; mix: Record<string, number>
    /** Whose outline each place is (castTex), and each one's pencil colour. */
    who?: Tex; cast?: number[] }
  /** A hatch look's layers: dark strokes (a alpha, k ink colour: multiply),
   *  light strokes (b, h: screen), the far pencil (p: multiply by `pencil`). */
  hatch?: { a: Tex; k: Tex; b: Tex; h: Tex; p: Tex; pencil: string; background: boolean; mix: Record<string, number> }
  /** A drawing look's layers in its order: colour, alpha and blend mode
   *  (0 normal, 1 multiply, 2 screen, 3 add, 4 hard light, 5 normal in
   *  the colour of what it is laid on); `picture` is the strip's source
   *  picture (not to be released: runChain owns it). */
  look?: { layers: { c: Tex; a: Tex; mode: number }[]; picture: Tex
    /** Times the card's own Strength (a Shading mix after a Stipple / Halftone card). */
    strength?: number }
}
export type { AuxKind }
