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
import { CARD_TOUCH_REACH, cardVisualRect, isHiddenDeckMember } from '../hooks/useCardDecks'
import type { ChainItem } from './fx/chain'
import { docked, dockedCards, type DockedClip } from './filmShots'
import { newStyleCard, setStyleItems, styleOf, tweakedItems, type StyleTweaks } from './styleCard'
import { create } from 'zustand'
import { handFramesToRenderer, hashOf, motionAttach, motionDrawAll, motionRescan, setOnSlowDraw, setRendererHas, useClipMotion } from './fx/clipMotion'
import { clipFileUrl } from './fx/clipSource'
import { dialRedraws } from './fx/aiEffects'
import { effectParams } from './fx/effects'
import { loadImage } from './fx/chain'
import { cardFaceSize, createMediaCard } from './cardGrid'
import { markNew } from './newCards'
import { diskFileUrl } from './diskUrl'
import { CAST_MOST, type CastMember } from './fx/aiEffects'
import type { LookRenderJob, LookRenderStatus } from '../types/desktop'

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
      // Changed again: not decided on any more.
      delete s[k].kept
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
  writeMix(nodeId, s => { for (const k of keys) { s[k] = { ...s[k], tweaks: {} }; delete s[k].kept } return s })
}

/** Make a shot's settings the look's own, for every shot that wears it. One
 *  undo. `also`: shots with the very same change, which is in the look now too.
 *  Resolves the Style card's id, or null when the shot has no look. */
export function saveShotToStyle(nodeId: string, key: string, styles: ProjectGroup[], also: Iterable<string> = []): string | null {
  const shots = useFreeNodeStore.getState().nodes[nodeId]?.lookMix?.shots ?? {}
  const card = lookFor(shots, styles, key)
  const look = styleOf(card ?? undefined)
  if (!card || !look) return null
  checkpoint()
  setStyleItems(card.id, tweakedItems(look.items, shots[key]?.tweaks))
  // These are the look's own now: the shot no longer differs from it.
  writeMix(nodeId, s => { for (const k of new Set([key, ...also])) { s[k] = { ...s[k], tweaks: {} }; delete s[k].kept } return s })
  return card.id
}

// ── A changed look: what should happen to the change (the film look mixer's four choices) ──

/** Does the shot play anything else than its look as the Style card has it? */
export function shotChanged(shots: MixShots, styles: ProjectGroup[], key: string): boolean {
  const tw = shots[key]?.tweaks
  if (!tw || !Object.keys(tw).length) return false
  const look = styleOf(lookFor(shots, styles, key) ?? undefined)
  return !!look && JSON.stringify(tweakedItems(look.items, tw)) !== JSON.stringify(look.items)
}
/** Changed, and not decided yet. */
export const shotUndecided = (shots: MixShots, styles: ProjectGroup[], key: string): boolean => !shots[key]?.kept && shotChanged(shots, styles, key)
/** This shot and the others with the very same undecided change to the same look: one choice covers them all. */
export function sameChange(shots: MixShots, styles: ProjectGroup[], key: string, keys: string[]): string[] {
  if (!shotUndecided(shots, styles, key)) return [key]
  const card = lookFor(shots, styles, key), sig = JSON.stringify(shotLookItems(shots, styles, key))
  return keys.filter(k => k === key || (lookFor(shots, styles, k)?.id === card?.id && shotUndecided(shots, styles, k) && JSON.stringify(shotLookItems(shots, styles, k)) === sig))
}
/** The shots keep their own settings, as their own. One undo. */
export function keepForShots(nodeId: string, keys: Iterable<string>): void {
  checkpoint()
  writeMix(nodeId, s => { for (const k of keys) s[k] = { ...s[k], kept: true }; return s })
}
/** Other shots get this shot's look and its own settings. One undo. */
export function copyShotTo(nodeId: string, key: string, keys: Iterable<string>, styles: ProjectGroup[]): void {
  checkpoint()
  writeMix(nodeId, s => {
    const from = s[key], style = lookFor(s, styles, key)?.id
    for (const k of keys) if (k !== key) {
      s[k] = { ...s[k], ...(style ? { style } : {}), tweaks: structuredClone(from?.tweaks ?? {}) }
      if (from?.kept) s[k].kept = true; else delete s[k].kept
    }
    return s
  })
}

// ── Setups: the look of every shot, under a name (the film look mixer's own). The one in use is `shots`; the
// others wait in `setups`. A shot's flag is a note about the shot, not part of a setup: it stays as setups change. ──
type Mix = NonNullable<FreeNodeData['lookMix']>
export const mainSetup = (m: Mix | undefined): string => m?.setup ?? 'Setup 1'
const mixOf = (nodeId: string): Mix | undefined => useFreeNodeStore.getState().nodes[nodeId]?.lookMix
const setMix = (nodeId: string, m: Mix) => { checkpoint(); useFreeNodeStore.getState().updateFreeNode(nodeId, { lookMix: m }) }
const bare = (shots: MixShots): MixShots => Object.fromEntries(Object.entries(shots).map(([k, v]) => { const { flag: _f, note: _n, ...rest } = v; return [k, rest] }))
// How the looks stand in the mixer's row. The Style cards themselves are left alone.
type LookRow = NonNullable<Mix['looks']>
const setRow = (nodeId: string, change: LookRow) => { const m = mixOf(nodeId) ?? { shots: {} }; setMix(nodeId, { ...m, looks: { ...m.looks, ...change } }) }
/** Put a look where another one is (`all`: the looks as they stand now). Moved there, it is up front. */
export function moveLook(nodeId: string, all: string[], id: string, to: string): void {
  const from = all.indexOf(id), at = all.indexOf(to)
  if (from < 0 || at < 0 || from === at) return
  const order = all.filter(x => x !== id)
  order.splice(at, 0, id)
  setRow(nodeId, { order, away: (mixOf(nodeId)?.looks?.away ?? []).filter(x => x !== id) })
}
/** Keep a look up front, or under "more looks". */
export function pinLook(nodeId: string, id: string, on: boolean): void {
  const away = (mixOf(nodeId)?.looks?.away ?? []).filter(x => x !== id)
  setRow(nodeId, { away: on ? away : [...away, id] })
}
export function colourLook(nodeId: string, colours: Record<string, string>): void {
  setRow(nodeId, { colours: { ...mixOf(nodeId)?.looks?.colours, ...colours } })
}

/** Why a setup cannot have this name, or null. */
function badName(m: Mix | undefined, name: string): string | null {
  if (!name) return 'Give it a name'
  return name === mainSetup(m) || m?.setups?.[name] ? `There is already a setup called ${name}` : null
}
/** Swap every shot to another setup; the one in use is kept as it is. One undo. */
export function openSetup(nodeId: string, name: string): void {
  const m = mixOf(nodeId), next = m?.setups?.[name]
  if (!m || !next) return
  const { [name]: _, ...rest } = m.setups!
  const shots: MixShots = { ...next.shots }
  for (const [k, v] of Object.entries(m.shots)) if (v.flag) shots[k] = { ...shots[k], flag: v.flag, ...(v.note ? { note: v.note } : {}) }
  setMix(nodeId, { ...m, shots, setup: name, setups: { ...rest, [mainSetup(m)]: { shots: bare(m.shots), at: Date.now() } } })
}
/** Go on in a new setup that starts as this one; this one keeps what it has now. Resolves why not, or null. */
export function saveAsSetup(nodeId: string, name: string): string | null {
  const m = mixOf(nodeId) ?? { shots: {} }, to = name.trim(), bad = badName(m, to)
  if (bad) return bad
  setMix(nodeId, { ...m, setup: to, setups: { ...m.setups, [mainSetup(m)]: { shots: bare(m.shots), at: Date.now() } } })
  return null
}
export function duplicateSetup(nodeId: string, of: string, name: string): string | null {
  const m = mixOf(nodeId) ?? { shots: {} }, to = name.trim(), bad = badName(m, to)
  if (bad) return bad
  const shots = of === mainSetup(m) ? bare(m.shots) : m.setups?.[of]?.shots
  if (!shots) return `There is no setup called ${of}`
  setMix(nodeId, { ...m, setups: { ...m.setups, [to]: { shots: structuredClone(shots), at: Date.now() } } })
  return null
}
export function renameSetup(nodeId: string, of: string, name: string): string | null {
  const m = mixOf(nodeId) ?? { shots: {} }, to = name.trim()
  if (to === of) return null
  const bad = badName(m, to)
  if (bad) return bad
  if (of === mainSetup(m)) { setMix(nodeId, { ...m, setup: to }); return null }
  const { [of]: was, ...rest } = m.setups ?? {}
  if (was) setMix(nodeId, { ...m, setups: { ...rest, [to]: was } })
  return null
}
export function deleteSetup(nodeId: string, name: string): void {
  const m = mixOf(nodeId)
  if (!m?.setups?.[name]) return
  const { [name]: _, ...rest } = m.setups
  setMix(nodeId, { ...m, setups: rest })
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
    for (const k of wear) { s[k] = { ...s[k], style: made.id, tweaks: {} }; delete s[k].kept }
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
/** A look's effects with the film's characters on its Line mix: each one's outline in their own colour. */
export function withCast(items: ChainItem[], cast: CastMember[] | undefined, fore?: string): ChainItem[] {
  const on = (cast ?? []).filter(c => c.words.trim()), front = fore?.trim()
  return on.length || front ? items.map(x => (x.kind !== 'effect' ? x : x.effect === 'linemix' && on.length ? { ...x, cast: on } : x.effect === 'shademix' && front ? { ...x, fore: front } : x)) : items
}
/** Set what can stand in front ('': nothing). No undo step of its own. */
export function setFore(nodeId: string, words: string): void {
  const node = useFreeNodeStore.getState().nodes[nodeId]
  if (node) useFreeNodeStore.getState().updateFreeNode(nodeId, { lookMix: { ...node.lookMix, shots: node.lookMix?.shots ?? {}, fore: words.trim() || undefined } })
}
/** Set the film's characters and their colours. No undo step of its own. */
export function setCast(nodeId: string, cast: CastMember[]): void {
  const node = useFreeNodeStore.getState().nodes[nodeId]
  if (!node) return
  const mix = { ...node.lookMix, shots: node.lookMix?.shots ?? {}, cast: cast.slice(0, CAST_MOST) }
  if (!cast.length) delete (mix as { cast?: unknown }).cast
  useFreeNodeStore.getState().updateFreeNode(nodeId, { lookMix: mix })
}
/** The chain a shot plays: itself through the look it wears, with its own settings. */
export function shotItems(nodeId: string, c: DockedClip, styles: ProjectGroup[]): ChainItem[] {
  const mix = useFreeNodeStore.getState().nodes[nodeId]?.lookMix
  return [shotSource(c), ...withCast(shotLookItems(mix?.shots ?? {}, styles, c.key), mix?.cast, mix?.fore)]
}
/** Draw these moving shots' frames ahead through their looks (keys null: all
 *  docked), in the order given, one after another; off stops it. */
export function drawAhead(nodeId: string, clips: DockedClip[], styles: ProjectGroup[], keys: string[] | null, on: boolean): void {
  // In the desktop app the shots are drawn by the renderer, a program of its own: this window only asks.
  if (canRender()) { void renderDraw(nodeId, clips, styles, keys, on); return }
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
  if (canRender()) return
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

// ── The standalone renderer (electron/lookRender.cjs). Drawing every shot through its look, and baking, are not
// this window's work in the desktop app (Brian 2026-12-15: shots that are on disk must not need VidBars open):
// a program of its own draws them from disk, two at a time, sets a stuck shot aside and tries it again, and
// goes on from the frames it has after a stop or a restart. Here a job is written for it, and how it stands is
// read, so the mixer can show it. ──

/** How a Film Look tool's rendering stands. */
export interface RenderView {
  /** The renderer is running. */
  renderer: boolean
  draw: LookRenderStatus | null
  bake: LookRenderStatus | null
  /** Per shot, its frames on disk through the look it wears now. */
  drawn: Record<string, { drawn: number; of: number }>
  /** Per moving shot, the look it wears now (hashed). */
  looks: Record<string, string>
  /** Shots whose every layer is drawn for the look they wear now, however its layers are mixed: they play as they are. */
  laid: Record<string, true>
}
export const useLookRender = create<{ byNode: Record<string, RenderView>; off: boolean }>(() => ({ byNode: {}, off: false }))

/** Whether this window can hand work to the renderer: the desktop app, restarted since it got one. A window
 *  reloaded onto new code while the app itself is still the one from before has the calls but nothing behind
 *  them to answer (`off`); it goes on drawing in the window, as it did, until the app is opened again. */
export const canRender = (): boolean => typeof window !== 'undefined' && !!window.vidbarsDesktop?.lookRenderStart && !!window.vidbarsDesktop.lookRenderState
  && !useLookRender.getState().off
if (typeof window !== 'undefined') void window.vidbarsDesktop?.lookRenderState?.('', []).catch(() => { useLookRender.setState({ off: true }) })
/** Waiting or being drawn. */
export const renderOpen = (s: LookRenderStatus | null | undefined): boolean => !!s && (s.state === 'waiting' || s.state === 'running')

const lookOf = (items: ChainItem[]): string => hashOf(JSON.stringify(items))

/** What has to be DRAWN for a shot: its look without the settings that only mix what is drawn. Moving one of those
 *  asks nothing of the renderer (Brian 2026-12-16: Halftone strength set it drawing the shot again). */
function drawingOf(items: ChainItem[]): string {
  type E = { effect: Extract<ChainItem, { kind: 'effect' }>['effect']; params?: Record<string, number>; text?: string; off?: boolean; solo?: boolean }
  const one = (x: E) => [x.effect, x.text ?? '', !!x.off, !!x.solo,
    Object.entries(effectParams(x.effect, x.params)).filter(([k]) => x.effect === 'depth' || dialRedraws(x.effect, k)).sort(([a], [b]) => (a < b ? -1 : 1))]
  const walk = (l: ChainItem[]): unknown[] => l.map(x => (x.kind === 'effect' ? [...one(x), (x.inputs ?? []).map(one), (x.rows ?? []).map(walk)] : x))
  return hashOf(JSON.stringify(walk(items)))
}
/** Per tool and shot, the drawing that was last finished for it: kept on this computer, as the drawn layers are. */
const laidStore = (nodeId: string) => `vidbars.lookMix.laid.${nodeId}`
const laidBy = new Map<string, Record<string, string>>()
const laidOf = (nodeId: string): Record<string, string> => {
  let l = laidBy.get(nodeId)
  if (!l) { try { l = JSON.parse(localStorage.getItem(laidStore(nodeId)) ?? '{}') ?? {} } catch { l = {} } laidBy.set(nodeId, l!) }
  return l!
}
const keepLaid = (nodeId: string) => { try { localStorage.setItem(laidStore(nodeId), JSON.stringify(laidOf(nodeId))) } catch { /* private window */ } }
setOnSlowDraw(engine => {
  for (const id of laidBy.keys()) {
    const key = engine.startsWith(`mix:${id}:`) ? engine.slice(`mix:${id}:`.length) : ''
    if (key && laidOf(id)[key]) { delete laidOf(id)[key]; keepLaid(id) }
  }
})

/** A picture kept inside the project, as the renderer can read it. */
async function stillForRenderer(url: string): Promise<string | null> {
  if (url.startsWith('/') || url.startsWith('data:')) return url
  const img = await loadImage(url)
  if (!img) return null
  const c = document.createElement('canvas')
  c.width = img.naturalWidth; c.height = img.naturalHeight
  c.getContext('2d')!.drawImage(img, 0, 0)
  try { return c.toDataURL('image/png') } catch { return null }
}

/** Hand shots to the renderer (keys null: all docked). `draw`: every frame of the moving shots at the mixer's
 *  size, for it to play; `bake`: every shot at full size as a movie, and with `film` those joined into one.
 *  Resolves the job's id, with the shots that have no file on this computer (left out), or why not. */
export async function startRender(nodeId: string, clips: DockedClip[], styles: ProjectGroup[], keys: string[] | null,
  mode: 'draw' | 'bake', film = false): Promise<{ id: string; left: string[] } | { error: string }> {
  const d = window.vidbarsDesktop
  if (!d?.lookRenderStart) return { error: 'Close VidBars and open it again once, so it can start the renderer.' }
  const once = `${nodeId}|${mode}`
  if (startingRender.has(once)) return { error: 'Already starting' }
  startingRender.add(once)
  try { return await beginRender(d, nodeId, clips, styles, keys, mode, film) } finally { startingRender.delete(once) }
}
const startingRender = new Set<string>()
async function beginRender(d: NonNullable<typeof window.vidbarsDesktop>, nodeId: string, clips: DockedClip[], styles: ProjectGroup[], keys: string[] | null,
  mode: 'draw' | 'bake', film: boolean): Promise<{ id: string; left: string[] } | { error: string }> {
  const shots: LookRenderJob['shots'] = []
  const left: string[] = []
  const all = useFreeNodeStore.getState().nodes[nodeId]?.lookMix?.shots ?? {}
  for (const c of clips) {
    if (keys && !keys.includes(c.key)) continue
    const moving = shotMoves(c)
    if (mode === 'draw' && !moving) continue
    const items = shotItems(nodeId, c, styles)
    const src = items[0] as ShotSource
    // Frames are kept under the look as THIS window names it, so the mixer finds them.
    const look = lookOf(items)
    let source: ShotSource | null = src
    if (moving) {
      const file = src.video!.startsWith('/') ? src.video! : await clipFileUrl(src.video!)
      source = file ? { ...src, video: file } : null
    } else {
      const url = await stillForRenderer(src.url)
      source = url ? { ...src, url } : null
    }
    if (!source) { left.push(c.label); continue }
    shots.push({
      key: c.key, label: c.label, engine: mixKey(nodeId, c), look, items: [source, ...items.slice(1)],
      name: `${c.label} ${lookFor(all, styles, c.key)?.name ?? 'look'}`.trim(),
      ...(moving ? {} : { still: true, hold: c.out }),
    })
  }
  if (!shots.length) return { error: left.length ? 'None of these shots is a file on this computer' : 'No shots to draw' }
  // What this window drew itself goes over first, so the renderer starts from it.
  if (mode === 'draw') for (const s of shots) await handFramesToRenderer(s.engine, s.look)
  const r = await d.lookRenderStart!({ nodeId, mode, shots, ...(film ? { film: true, filmName: `${styles[0]?.name ?? 'Film look'} film` } : {}) })
  void pollRender()
  return r.id ? { id: r.id, left } : { error: r.error ?? 'The renderer did not start' }
}

/** The shot being looked at is drawn next, when it is still waiting in the tool's open draw job. */
export function renderFirst(nodeId: string, key: string): void {
  const j = useLookRender.getState().byNode[nodeId]?.draw
  if (j && renderOpen(j) && j.shots[key] && (j.shots[key].state === 'waiting' || j.shots[key].state === 'stuck')) void window.vidbarsDesktop?.lookRenderFirst?.(j.id, key)
}

/** Stop a tool's open draw or bake job. What it drew is kept. */
export async function stopRender(nodeId: string, mode: 'draw' | 'bake'): Promise<void> {
  const j = useLookRender.getState().byNode[nodeId]?.[mode]
  if (j && renderOpen(j)) await window.vidbarsDesktop?.lookRenderStop?.(j.id)
  void pollRender()
}

/** Drawing ahead, in the desktop app: a draw job (on), or its stop (off, for all the shots). Shots asked for
 *  while a job is open join it: what it has not drawn yet stays in line behind them. */
async function renderDraw(nodeId: string, clips: DockedClip[], styles: ProjectGroup[], keys: string[] | null, on: boolean): Promise<void> {
  const movers = clips.filter(shotMoves)
  const whole = !keys || movers.every(c => keys.includes(c.key))
  if (whole) {
    const node = useFreeNodeStore.getState().nodes[nodeId]
    if (node && !!node.lookMix?.drawAll !== on) useFreeNodeStore.getState().updateFreeNode(nodeId, { lookMix: { ...node.lookMix, shots: node.lookMix?.shots ?? {}, drawAll: on } })
  }
  if (!on) { if (whole) await stopRender(nodeId, 'draw'); return }
  let want = whole ? null : keys
  const open = useLookRender.getState().byNode[nodeId]?.draw
  if (want && open && renderOpen(open)) {
    const rest = Object.entries(open.shots).filter(([k, v]) => v.state !== 'done' && !want!.includes(k)).map(([k]) => k)
    want = [...want, ...rest]
  }
  const order = want ? [...clips].sort((a, b) => want!.indexOf(a.key) - want!.indexOf(b.key)) : clips
  const r = await startRender(nodeId, order, styles, want, 'draw')
  if ('error' in r) console.warn('[look render]', r.error)
}

/** Engines the renderer is drawing for, by the look it draws them with. */
let rendering = new Map<string, string>()
setRendererHas((key, look) => rendering.get(key) === look)

/** Per tool: the looks a draw job was last started for (so one that cannot start is not asked for in a loop),
 *  the looks seen at the last poll (a look still being changed is not drawn yet), when a cut-short job was
 *  last taken up. */
const followed = new Map<string, { started: string; seen: string; resumed: number }>()
let polling = false

/** Read how every Film Look tool's rendering stands, take in what was drawn, and keep a tool that was asked to
 *  draw all its shots drawn as its looks change. */
export async function pollRender(): Promise<void> {
  const d = window.vidbarsDesktop
  if (!d?.lookRenderState || polling) return
  polling = true
  try {
    const { groups, boards } = useBoardsStore.getState()
    const now = new Map<string, string>()
    const views: Record<string, RenderView> = {}
    for (const node of Object.values(useFreeNodeStore.getState().nodes)) {
      if (node.type !== 'filmMixer') continue
      const dk = docked(node, groups, boards)
      const movers = dk.styles.length ? dk.clips.filter(shotMoves) : []
      const list = movers.map(c => ({ key: c.key, engine: mixKey(node.id, c), look: lookOf(shotItems(node.id, c, dk.styles)) }))
      const drawing = new Map(movers.map(c => [c.key, drawingOf(shotItems(node.id, c, dk.styles))]))
      const st = await d.lookRenderState(node.id, list)
      if (!st) continue
      const prev = useLookRender.getState().byNode[node.id]
      const had = laidOf(node.id)
      let more = false
      for (const x of list) {
        const v = st.drawn[x.key]
        if (v && v.of > 0 && v.drawn >= v.of && had[x.key] !== drawing.get(x.key)) { had[x.key] = drawing.get(x.key)!; more = true }
      }
      if (more) keepLaid(node.id)
      const laid = Object.fromEntries(list.filter(x => had[x.key] === drawing.get(x.key)).map(x => [x.key, true as const]))
      const view: RenderView = { ...st, looks: Object.fromEntries(list.map(x => [x.key, x.look])), laid }
      views[node.id] = prev && JSON.stringify(prev) === JSON.stringify(view) ? prev : view
      for (const x of list) {
        const v = st.draw && renderOpen(st.draw) && !st.draw.interrupted ? st.draw.shots[x.key] : undefined
        if (v && v.look === x.look && v.state !== 'failed' && v.state !== 'done') { now.set(x.engine, x.look); rendering.set(x.engine, x.look) }
      }
      for (const x of list) if (st.drawn[x.key]?.drawn !== prev?.drawn[x.key]?.drawn) motionRescan(x.engine)
      const f = followed.get(node.id) ?? { started: '', seen: '', resumed: 0 }
      followed.set(node.id, f)
      // Cut short (the computer went off, the renderer was ended): taken up again.
      if ((st.draw?.interrupted || st.bake?.interrupted) && Date.now() - f.resumed > 30_000) { f.resumed = Date.now(); void d.lookRenderResume?.() }
      // Asked to draw all its shots: a look changed since, or a shot docked, and it is drawn again, once the
      // change has stood for a poll (a dial being dragged is not a look yet).
      const sig = JSON.stringify(list)
      if (node.lookMix?.drawAll && list.length) {
        const j = st.draw
        // Only the shots whose layers have to be drawn: what a mixing dial changes is put together as it plays.
        const want = list.filter(x => !laid[x.key])
        const covered = !!j && j.state !== 'stopped' && want.every(x => j.shots[x.key]?.look === x.look)
        if (want.length && !covered && f.seen === sig && f.started !== sig) {
          f.started = sig
          void startRender(node.id, dk.clips, dk.styles, want.map(x => x.key), 'draw')
        }
      }
      f.seen = sig
      if (st.bake && (st.bake.state === 'done' || st.bake.state === 'failed') && !st.bake.collected) await collectBake(node.id, st.bake)
    }
    rendering = now
    const cur = useLookRender.getState().byNode
    const ks = Object.keys(views)
    if (ks.length !== Object.keys(cur).length || ks.some(k => cur[k] !== views[k])) useLookRender.setState({ byNode: views })
  } catch { /* the stores are not up yet, or the desktop is restarting */ } finally {
    polling = false
  }
}

/** A finished bake's shots as one deck below the mixer, in the deck's order, with the film (when one was
 *  joined) as the card after them. Once: also when the bake ended while VidBars was closed. */
async function collectBake(nodeId: string, bake: LookRenderStatus): Promise<void> {
  const d = window.vidbarsDesktop
  const made = Object.values(bake.shots).filter(v => v.state === 'done' && v.out).map(v => ({ url: diskFileUrl(v.out!), video: !!v.video, label: v.label }))
  if (bake.film?.state === 'done' && bake.film.path) made.push({ url: diskFileUrl(bake.film.path), video: true, label: bake.film.path.replace(/^.*[\\/]/, '').replace(/ \d{8}-\d{6}.*$/, '') })
  if (!(await d?.lookRenderCollected?.(bake.id))) return
  const node = useFreeNodeStore.getState().nodes[nodeId]
  if (!made.length || !node) return
  const size = cardFaceSize()
  const perRow = 8
  // Below the mixer and whatever is docked to it, clear of a card's whole touching reach and half a card more:
  // set down touching, the new cards would join the deck and be shots of the mixer themselves.
  const bs = useBoardsStore.getState()
  const zoom = useCanvasStore.getState().zoom
  const bottoms = dockedCards(node, bs.groups, bs.boards).map(g => cardVisualRect(g, bs.boards, zoom)?.rect.bottom ?? -Infinity)
  const x0 = node.x + size.w / 2, y0 = Math.max(node.y + node.height, ...bottoms) + CARD_TOUCH_REACH + size.h
  checkpoint()
  markNew(made.map((r, k) => createMediaCard(
    { cx: x0 + (k % perRow) * size.w, cy: y0 + Math.floor(k / perRow) * size.h },
    [{ media: { url: r.url, type: r.video ? 'video' : 'image', originalName: r.label }, label: r.label }])))
}

if (typeof window !== 'undefined') window.setInterval(() => { void pollRender() }, 2000)
