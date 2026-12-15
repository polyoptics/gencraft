// lookRenderPage.ts — the standalone look renderer's page (electron/lookRender.cjs).
//
// Not the app: no canvas, no stores, no window anyone looks at. It is the SAME drawing code the look mixer
// runs (runChain and what its effects need), in a hidden window of a program of its own, so a frame it makes is
// the frame the mixer would have made, and a render goes on with VidBars closed. The renderer hands it one shot
// at a time; it draws the shot's missing frames chunk by chunk and hands each back as a JPEG, which the
// renderer writes to disk.

import { clipChunkError, setClipChunk, stripNeedsAux } from '../utils/fx/aiEffects'
import { forgetImage, runChain, warmChain, type ChainItem } from '../utils/fx/chain'
import { clipChunks, openClip } from '../utils/fx/clipSource'

export interface RenderShot {
  /** The renderer's name for this piece of work. */
  id: string
  /** The shot (a source with `video`, or a still) and the look it wears. */
  items: ChainItem[]
  /** The long edge a frame is put together at. */
  side: number
  /** The long edge the drawing tools draw at, when not `side` (the mixer's frames: small, from full drawings). */
  drawSide?: number
  /** JPEG quality, 0..1. */
  quality: number
}
export type RenderResult = { ok: true; made: number } | { error: string } | { stopped: true }

interface Bridge {
  /** The shot's own numbers; resolves the frames already on disk. */
  lrOpen(id: string, meta: { first: number; end: number; fps: number; n: number; w: number; h: number }): Promise<number[]>
  /** One finished frame. Resolves false when the job was stopped. */
  lrFrame(id: string, frame: number, dataUrl: string): Promise<boolean>
  lrNote(id: string, note: string): void
  /** The file ends before its header said: the shot ends at this frame. */
  lrEnds(id: string, end: number): void
}
const bridge = (): Bridge => window.vidbarsDesktop as unknown as Bridge

type Source = Extract<ChainItem, { kind: 'source' }>

/** Draw a moving shot's missing frames. */
async function shot(spec: RenderShot): Promise<RenderResult> {
  const d = bridge()
  const src = spec.items[0]
  if (src?.kind !== 'source' || !src.video) return { error: 'not a moving shot' }
  const clip = await openClip({ url: src.video, clipIn: src.clipIn, clipOut: src.clipOut, label: src.label })
  if ('error' in clip) return { error: clip.error }
  if (!clip.workerId) return { error: 'This shot is not a file on this computer' }
  const { first, end } = clip
  const have = new Set(await d.lrOpen(spec.id, { first, end, fps: clip.fps, n: clip.n, w: clip.w, h: clip.h }))
  const aux = stripNeedsAux(spec.items)
  const drawSide = spec.drawSide ?? spec.side
  const total = end - first
  let made = 0
  for (const ch of clipChunks(first, end, clip.n)) {
    const need: number[] = []
    for (let f = ch.start; f < ch.start + ch.count; f++) if (!have.has(f)) need.push(f)
    if (!need.length) continue
    const range = { id: clip.workerId, start: ch.lo, count: ch.hi - ch.lo }
    // The slow half: the drawing tools draw the chunk as one sequence (kept on disk by what it is made from,
    // so what the mixer or an earlier run already drew is read, not drawn again).
    if (aux) {
      d.lrNote(spec.id, `Drawing frames ${ch.start - first + 1} to ${ch.start - first + ch.count} of ${total}`)
      await warmChain(spec.items, range, Math.max(clip.w, clip.h), drawSide)
    }
    const got = await clip.read(ch.lo, ch.hi)
    if ('error' in got) return { error: got.error }
    if (aux) setClipChunk({ ...range, total: clip.n, urls: got.urls })
    try {
      // The fast half: each frame put together from the drawings.
      for (const f of need) {
        const t = f - ch.lo
        if (t >= got.urls.length) {
          // The file holds fewer frames than its header said: the shot ends here.
          d.lrEnds(spec.id, ch.lo + got.urls.length)
          return { ok: true, made }
        }
        d.lrNote(spec.id, `Frame ${f - first + 1} of ${total}`)
        const r = await runChain([{ ...(src as Source), url: got.urls[t], video: undefined }, ...spec.items.slice(1)], spec.side, false,
          spec.drawSide ? { drawSide: spec.drawSide } : {})
        forgetImage(got.urls[t])
        const failed = aux ? clipChunkError() : null
        if (failed) return { error: failed }
        const out = r.outputs[0]
        for (const o of r.outputs.slice(1)) o.canvas.width = o.canvas.height = 0
        if (!out) return { error: `frame ${f - first + 1}: ${r.error ?? 'nothing came out'}` }
        const jpg = out.canvas.toDataURL('image/jpeg', spec.quality)
        out.canvas.width = out.canvas.height = 0
        if (jpg.length < 64) return { error: `frame ${f - first + 1} came back empty` }
        if (!(await d.lrFrame(spec.id, f, jpg))) return { stopped: true }
        made++
      }
    } finally {
      if (aux) setClipChunk(null)
      got.release()
    }
  }
  return { ok: true, made }
}

/** A still through its look, at full size: resolves it as a JPEG data url. */
async function still(spec: RenderShot): Promise<{ url: string } | { error: string }> {
  const r = await runChain(spec.items, spec.side, false)
  const out = r.outputs[0]
  if (!out) return { error: r.error ?? 'nothing came out' }
  const url = out.canvas.toDataURL('image/jpeg', spec.quality)
  out.canvas.width = out.canvas.height = 0
  return url.length < 64 ? { error: 'the picture came back empty' } : { url }
}

;(window as unknown as { __lookRender: unknown }).__lookRender = { shot, still }
