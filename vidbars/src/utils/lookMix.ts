// lookMix.ts — what a look mixer's shots wear, and the ways it changes
// (Brian 2026-12-14: "looking through them all, saving and dropping the
// presets, creating them, changing the options. It's all saving in real
// time, and then I can bake it at the end").
//
// The mixer's window (components/FilmMixer/LookMixer) and the connector
// (utils/agentDoor) both write through here, so a change Claude makes is the
// change the artist's own click makes. What each shot wears is kept on the
// Film Look node (FreeNodeData.lookMix) the moment it changes; the looks
// themselves live on their Style cards.

import { useBoardsStore, type ProjectGroup } from '../store/boardsStore'
import { useCanvasStore } from '../store/canvasStore'
import { useFreeNodeStore, type FreeNodeData } from '../store/freeNodeStore'
import { useUndoCoordinator } from '../store/undoCoordinator'
import { cardVisualRect, isHiddenDeckMember } from '../hooks/useCardDecks'
import type { ChainItem } from './fx/chain'
import { docked, type DockedClip } from './filmShots'
import { newStyleCard, setStyleItems, styleOf, tweakedItems, type StyleTweaks } from './styleCard'
import { motionAttach, motionDrawAll, useClipMotion } from './fx/clipMotion'

export type MixShots = NonNullable<FreeNodeData['lookMix']>['shots']

const checkpoint = () => useUndoCoordinator.getState().checkpoint()

/** Change what the shots of a mixer wear. */
export function writeMix(nodeId: string, fn: (s: MixShots) => MixShots): void {
  const node = useFreeNodeStore.getState().nodes[nodeId]
  if (!node) return
  useFreeNodeStore.getState().updateFreeNode(nodeId, { lookMix: { ...node.lookMix, shots: fn({ ...(node.lookMix?.shots ?? {}) }) } })
}

/** The look a shot wears: the one given to it, else the first docked. */
export function lookFor(shots: MixShots, styles: ProjectGroup[], key: string): ProjectGroup | null {
  const want = shots[key]?.style
  return styles.find(g => g.id === want) ?? styles[0] ?? null
}

/** A shot's look as it plays: the Style card's effects with the shot's own
 *  settings over them. */
export function shotLookItems(shots: MixShots, styles: ProjectGroup[], key: string): ChainItem[] {
  const look = styleOf(lookFor(shots, styles, key) ?? undefined)
  return look ? tweakedItems(look.items, shots[key]?.tweaks) : []
}

/** Give a look to shots. One undo. */
export function giveLook(nodeId: string, keys: Iterable<string>, styleId: string): void {
  checkpoint()
  writeMix(nodeId, s => { for (const k of keys) s[k] = { ...s[k], style: styleId }; return s })
}

/** Change one effect's settings (or a Segment card's words) for shots. No
 *  undo step of its own: a slider drag makes one when it starts. */
export function setShotTweak(nodeId: string, keys: Iterable<string>, effectId: string,
  change: { params?: Record<string, number>; text?: string } | null): void {
  writeMix(nodeId, s => {
    for (const k of keys) {
      const tw: StyleTweaks = { ...(s[k]?.tweaks ?? {}) }
      const t = { ...tw[effectId] }
      if (change === null) delete tw[effectId]
      else tw[effectId] = { ...t, ...(change.text !== undefined ? { text: change.text } : {}), ...(change.params ? { params: { ...t.params, ...change.params } } : {}) }
      s[k] = { ...s[k], tweaks: tw }
    }
    return s
  })
}

/** One setting of one effect back to the look's own value, for shots. One undo. */
export function resetShotParam(nodeId: string, keys: Iterable<string>, effectId: string, param: string): void {
  checkpoint()
  writeMix(nodeId, s => {
    for (const k of keys) {
      const tw = { ...(s[k]?.tweaks ?? {}) }
      const p = { ...tw[effectId]?.params }
      delete p[param]
      tw[effectId] = { ...tw[effectId], params: p }
      s[k] = { ...s[k], tweaks: tw }
    }
    return s
  })
}

/** Drop the shots' own settings: back to the look as its Style card has it. One undo. */
export function clearShots(nodeId: string, keys: Iterable<string>): void {
  checkpoint()
  writeMix(nodeId, s => { for (const k of keys) s[k] = { ...s[k], tweaks: {} }; return s })
}

/** Make a shot's settings the look's own, for every shot that wears it. One
 *  undo. Resolves the Style card's id, or null when the shot has no look. */
export function saveShotToStyle(nodeId: string, key: string, styles: ProjectGroup[]): string | null {
  const shots = useFreeNodeStore.getState().nodes[nodeId]?.lookMix?.shots ?? {}
  const card = lookFor(shots, styles, key)
  const look = styleOf(card ?? undefined)
  if (!card || !look) return null
  checkpoint()
  setStyleItems(card.id, tweakedItems(look.items, shots[key]?.tweaks))
  // These are the look's own now: the shot no longer differs from it.
  writeMix(nodeId, s => { s[key] = { ...s[key], tweaks: {} }; return s })
  return card.id
}

/** A shot's settings as a NEW look: a Style card of its own, set down
 *  touching the look it came from (so it is docked with it), worn by
 *  `wearers` (the shot itself when left out). The look it came from is not
 *  changed, and neither is what any other shot wears: `docked` (every shot
 *  of the mixer) keeps the look it has now, also the shots that only wore
 *  the first look because none was given to them. One undo. Resolves the
 *  new card's id, or why not. */
export async function saveShotAsNewLook(nodeId: string, key: string, styles: ProjectGroup[],
  opts: { name?: string; face?: string | null; wearers?: Iterable<string>; docked?: Iterable<string> } = {}): Promise<{ id: string } | { error: string }> {
  const shots = useFreeNodeStore.getState().nodes[nodeId]?.lookMix?.shots ?? {}
  const card = lookFor(shots, styles, key)
  const look = styleOf(card ?? undefined)
  if (!card || !look) return { error: 'This shot has no look to save from. Dock a Style card with the deck first.' }
  const taken = new Set(useBoardsStore.getState().groups.map(g => g.name))
  let name = (opts.name ?? '').trim()
  if (!name) { let n = 2; do name = `${card.name} ${n++}`; while (taken.has(name)) }
  checkpoint()
  // What every shot wears now, by name: a new card can land first in the
  // deck's reading order, and "the first look" must not move with it.
  const worn = new Map([...(opts.docked ?? [])].map(k => [k, lookFor(shots, styles, k)?.id] as const))
  const spot = besideCard(card)
  const made = await newStyleCard({ name, items: tweakedItems(look.items, shots[key]?.tweaks), from: look.from, face: opts.face ?? null, at: spot.mid })
  if ('error' in made) return made
  // Flush against its neighbour, top edges level: where it was measured to go.
  const bs = useBoardsStore.getState()
  const g = bs.groups.find(x => x.id === made.id)
  const r = g && cardVisualRect(g, bs.boards, useCanvasStore.getState().zoom)?.rect
  if (g && r) bs.setGroupPosBatch([{ groupId: g.id, originX: g.originX + spot.left - r.left, originY: g.originY + spot.top - r.top }])
  const wear = new Set(opts.wearers ?? [key])
  wear.add(key)
  writeMix(nodeId, s => {
    for (const [k, id] of worn) if (id && !s[k]?.style) s[k] = { ...s[k], style: id }
    for (const k of wear) s[k] = { style: made.id, tweaks: {} }
    return s
  })
  return made
}

/** A spot touching the right of `card`, past whatever already lies there
 *  (cards shut inside a closed deck lie under its front card, and do not
 *  count), for a card of its size: its left and top, and its middle. */
function besideCard(card: ProjectGroup): { left: number; top: number; mid: { cx: number; cy: number } } {
  const bs = useBoardsStore.getState()
  const zoom = useCanvasStore.getState().zoom
  const r = cardVisualRect(card, bs.boards, zoom)?.rect
  if (!r) return { left: card.originX, top: card.originY, mid: { cx: card.originX, cy: card.originY } }
  const w = r.right - r.left
  const rects = bs.groups.filter(g => !g.pin && g.id !== card.id && !isHiddenDeckMember(g))
    .map(g => cardVisualRect(g, bs.boards, zoom)?.rect).filter((x): x is NonNullable<typeof x> => !!x)
    .filter(o => o.bottom > r.top + 1 && o.top < r.bottom - 1)
  let left = r.right + GAP
  for (let moved = true; moved;) {
    moved = false
    for (const o of rects) if (o.right > left - GAP + 1 && o.left < left + w) { left = o.right + GAP; moved = true }
  }
  return { left, top: r.top, mid: { cx: left + w / 2, cy: (r.top + r.bottom) / 2 } }
}

/** The gap touching cards are set at (utils/agentDoor TOUCH_GAP). */
const GAP = 8

// ── The mixer's window, for what only it can do ─────────────────────────

/** How a bake is going, as the mixer's header says it. */
export interface MixBake { text: string; running: boolean }

/** What an open look mixer lends the connector: its bake, which shot it
 *  shows, and its picture. Set while the mixer is on screen. */
export interface MixerHands {
  /** Bake these shots (null: all). False when a bake is already running. */
  bake(keys: string[] | null, film?: boolean): boolean
  stop(): void
  bakeState(): MixBake | null
  /** Show a shot (and select these, when given). */
  show(key: string, select?: string[]): void
  play(on: boolean): void
  showing(): { key: string | null; selected: string[]; playing: boolean }
  /** The picture it shows now, as a JPEG data url, for a new look's face. */
  face(): string | null
  /** How it is looked at and played: look B, wipe, mask, zoom, the frame, the
   *  in and out points, loop, neighbours, the selection as a run. Only what
   *  is given changes. */
  view(v: MixView): void
  viewing(): MixView
}
export interface MixView {
  b?: boolean; lookB?: string; wipe?: boolean; wipeAt?: number; mask?: boolean; zoom?: number
  /** The frame on show, from the shot's first (0). */
  frame?: number
  in?: number | null; out?: number | null
  loop?: boolean; neighbours?: number; playSelection?: boolean
  flag?: 'red' | 'amber' | 'blue' | null
}

export const mixerHands = new Map<string, MixerHands>()

// ── Drawing shots ahead. Not the open mixer's own work: it goes on while the
// artist is elsewhere on the canvas (the mixer's panel is not drawn when it
// is off screen), and the mixer joins the same engines when it comes back. ──
type ShotSource = Extract<ChainItem, { kind: 'source' }>
export const shotMoves = (c: DockedClip): boolean => c.kind === 'video' || !!c.gif
export const mixKey = (nodeId: string, c: DockedClip): string => `mix:${nodeId}:${c.key}`
/** A shot as the first picture of a chain. */
export function shotSource(c: DockedClip): ShotSource {
  const still = c.kind === 'image' ? c.url : c.poster ?? ''
  return {
    id: `shot:${c.key}`, kind: 'source', url: still, label: c.label,
    ...(shotMoves(c) ? { video: c.url } : {}),
    ...(c.kind === 'video' ? { clipIn: c.in || undefined, clipOut: Number.isFinite(c.out) ? c.out : undefined } : {}),
    ...(c.gif ? { gif: true } : {}),
  }
}
/** The chain a shot plays: itself through the look it wears, with its own settings. */
export function shotItems(nodeId: string, c: DockedClip, styles: ProjectGroup[]): ChainItem[] {
  const shots = useFreeNodeStore.getState().nodes[nodeId]?.lookMix?.shots ?? {}
  return [shotSource(c), ...shotLookItems(shots, styles, c.key)]
}
/** Draw these moving shots' frames ahead through their looks (keys null: all
 *  docked), in the order given, one after another; off stops it. */
export function drawAhead(nodeId: string, clips: DockedClip[], styles: ProjectGroup[], keys: string[] | null, on: boolean): void {
  // All of them: remembered on the tool, so it is taken up again after the
  // app reloads (what the drawing tool drew is kept on disk; the frames it
  // was put together into are not).
  const movers = clips.filter(shotMoves)
  if (!keys || movers.every(c => keys.includes(c.key))) {
    const node = useFreeNodeStore.getState().nodes[nodeId]
    if (node && !!node.lookMix?.drawAll !== on) useFreeNodeStore.getState().updateFreeNode(nodeId, { lookMix: { ...node.lookMix, shots: node.lookMix?.shots ?? {}, drawAll: on } })
  }
  for (const c of clips) {
    if (!shotMoves(c) || (keys && !keys.includes(c.key))) continue
    const k = mixKey(nodeId, c)
    motionAttach(k, shotItems(nodeId, c, styles))
    motionDrawAll(k, on)
  }
}
/** How far each moving shot is drawn with its look as it is now. */
export function drawnState(nodeId: string, clips: DockedClip[]): Record<string, { drawn: number; of: number; drawing?: true; note?: string; error?: string }> {
  const by = useClipMotion.getState().byKey
  const out: Record<string, { drawn: number; of: number; drawing?: true; note?: string; error?: string }> = {}
  for (const c of clips) {
    const e = by[mixKey(nodeId, c)]
    if (e) out[c.key] = { drawn: e.drawn, of: Math.max(0, e.end - e.first), ...(e.drawAll ? { drawing: true as const } : {}), ...(e.note ? { note: e.note } : {}), ...(e.error ? { error: e.error } : {}) }
  }
  return out
}

/** One shot as the connector reads it. */
export function shotSeconds(c: DockedClip): number | null {
  return c.kind === 'video' ? (Number.isFinite(c.out) ? Math.max(0, c.out - c.in) : null) : c.out
}

/** Take up drawing ahead where a reload left it, and keep it going as shots
 *  are docked: every Film Look tool that was asked to draw all its shots. */
function resumeDrawAhead(): void {
  const { groups, boards } = useBoardsStore.getState()
  for (const node of Object.values(useFreeNodeStore.getState().nodes)) {
    if (node.type !== 'filmMixer' || !node.lookMix?.drawAll) continue
    const d = docked(node, groups, boards)
    if (!d.clips.length || !d.styles.length) continue
    const by = useClipMotion.getState().byKey
    const waiting = d.clips.filter(c => shotMoves(c) && !by[mixKey(node.id, c)]?.drawAll && !by[mixKey(node.id, c)]?.error)
    if (waiting.length) drawAhead(node.id, d.clips, d.styles, waiting.map(c => c.key), true)
  }
}
if (typeof window !== 'undefined') window.setInterval(() => { try { resumeDrawAhead() } catch { /* the stores are not up yet */ } }, 5000)
