// Placing something from the top icon bar where you click.
//
// A toolbar button used to drop what it makes in the middle of the view,
// often on top of (or under) whatever was already there. Now the button
// picks the thing up: an outline of it, at the size it will be, follows the
// mouse over the canvas, and the next left click sets it down there (Brian
// 2026-11-03). Esc, or the lit button again, puts it back. Middle-drag and
// the wheel still move the camera while you aim.
//
// The outline is drawn by components/Canvas/PlaceGhost, inside the canvas's
// tilt stage, so tilted it lies on the ground like everything else; the
// cursor is read through the tilt (unprojectTilt), as a drag is. Its corner
// pulls onto the dot grid the way a dragged card's does; Ctrl places freely.
// At card zoom the cards are drawn over every tile and Viewer, so a box
// aimed onto a card rises clear of it: it shows, and lands, above.

import { bundleArea3dCard } from './area3dCard'
import { create } from 'zustand'
import { useCanvasStore } from '../store/canvasStore'
import { useBoardsStore } from '../store/boardsStore'
import { isTilted, unprojectTilt, useTiltStore, TILT_FAR } from '../store/tiltStore'
import { currentZone } from '../store/zoomZonesStore'
import { cardVisualRect, canvasObstacleGroups } from '../hooks/useCardDecks'
import { dotStep } from './dotGrid'
import { clientToCanvas } from './fx/createEffect'
import {
  addFreeNodeCentered, addBrowserNode, addViewerCentered, createCardOrBoardAt, createStorylineAt,
  freeNodeFootprint, viewerFootprint, cardFootprint, type Footprint,
} from './canvasCreate'
import { openFilmMixer, filmMixerSize } from '../components/FilmMixer/FilmMixerBody'
import { openRoughCut, roughCutSize } from '../components/RoughCut/RoughCutBody'
import { createLoopStrip, loopStripSize } from './fx/createEffect'
import { cardFaceSize } from './cardGrid'
import { useRailUiStore } from '../store/railUiStore'
import type { RailDropTarget } from './rail'
import type { EffectKind } from './fx/effects'
import type { CardType } from './cardTypes'
import { commitPrepared, type Prepared } from './projectInsert'
import { outlineOf } from './projectOutline'
import { useUndoCoordinator } from '../store/undoCoordinator'
import { useFreeNodeStore } from '../store/freeNodeStore'

export type PlaceKind = 'viewer' | 'pool' | 'prompt' | 'history' | 'browser' | 'filmMixer' | 'storyline' | 'cabinet' | 'roughCut' | 'loopStrip' | 'attributes' | 'promptCards' | 'area' | 'stateSpace' | 'gen3d' | 'new'
  /** An effect card picked off the Effects palette (`effect` says which). */
  | 'effect'
  /** A saved project picked to be set down (`project` holds it). */
  | 'project'

interface PlaceState {
  /** What is being placed, or null. */
  kind: PlaceKind | null
  /** The cursor on the canvas, in canvas units; null off it. */
  at: { cx: number; cy: number } | null
  /** Ctrl held: no snapping. */
  free: boolean
  /** kind 'effect': which effect. */
  effect: EffectKind | null
  /** kind 'effect': the place on a loop strip it would go into if set down
   *  now (the strip marks it; the outline steps aside), or null. */
  rail: RailDropTarget | null
  /** kind 'new': the type of card picked off the New card palette, or null
   *  for the plain button (a card, or a note at board zoom). */
  cardType: CardType | null
  /** kind 'project': the saved project, made ready (utils/projectInsert). */
  project: { name: string; prepared: Prepared; onPlaced?: (placed: import('./projectInsert').Placed, box: PlaceBox) => void } | null
}

const IDLE: PlaceState = { kind: null, at: null, free: false, effect: null, rail: null, cardType: null, project: null }
export const usePlacing = create<PlaceState>(() => ({ ...IDLE }))

/** The id the strip's drop mark is held under while an effect is placed. */
const RAIL_MARK = 'place-effect'
function markRail(target: RailDropTarget | null) {
  const ui = useRailUiStore.getState()
  if (target) ui.setDrop({ target, draggedId: RAIL_MARK })
  else if (ui.drop?.draggedId === RAIL_MARK) ui.setDrop(null)
}

export function startPlacing(kind: PlaceKind) {
  markRail(null)
  usePlacing.setState({ ...IDLE, kind })
}
/** Pick an effect card up off the palette: its outline follows the mouse,
 *  and the next click sets it down — on the canvas, or into a loop strip
 *  where the strip marks (between two of its cards, at either end, in a
 *  look row, or under a card as its input). */
export function startPlacingEffect(effect: EffectKind) {
  markRail(null)
  usePlacing.setState({ ...IDLE, kind: 'effect', effect })
}
/** Pick a card of a type up off the New card palette: its outline follows
 *  the mouse, and the next click sets it down. */
export function startPlacingCard(cardType: CardType) {
  markRail(null)
  usePlacing.setState({ ...IDLE, kind: 'new', cardType })
}
/** Pick a saved project up: the outline of all of it follows the mouse, and
 *  the next click sets it down there, clear of what you can see it would
 *  land on. `onPlaced` hears what was made. */
export function startPlacingProject(name: string, prepared: Prepared, onPlaced?: (placed: import('./projectInsert').Placed, box: PlaceBox) => void) {
  markRail(null)
  usePlacing.setState({ ...IDLE, kind: 'project', project: { name, prepared, onPlaced } })
}
export function cancelPlacing() {
  markRail(null)
  if (usePlacing.getState().kind) usePlacing.setState({ ...IDLE })
}

/** How an effect card is set down, given by the canvas (InfiniteCanvas),
 *  which already does it for one dragged off the palette: `rail` is where
 *  on a loop strip a card let go at client (x, y) would dock, `allowed`
 *  whether it can be let go there at all, `make` makes it. */
interface EffectPlacer {
  rail: (x: number, y: number) => RailDropTarget | null
  allowed: (x: number, y: number) => boolean
  make: (kind: EffectKind, x: number, y: number, at: { cx: number; cy: number }) => void
}
let effectPlacer: EffectPlacer | null = null
export function setEffectPlacer(p: EffectPlacer) { effectPlacer = p }
/** The toolbar button: pick it up, or (lit) put it back. */
export function togglePlacing(kind: PlaceKind) {
  if (usePlacing.getState().kind === kind) cancelPlacing()
  else startPlacing(kind)
}

/** The "new" button makes a card at card and block zoom, a note at board
 *  zoom (TopIconBar's onNew). */
const newIsNote = () => currentZone() === 'board' && !usePlacing.getState().cardType

/** A card just made by createCardOrBoardAt, given the type picked for it.
 *  Part of the same step (its checkpoint is already taken). A Prompt card
 *  starts as the Prompt card button's blank one does: named, rows up. */
function typeNewCard(boardId: string, type: CardType) {
  const bs = useBoardsStore.getState()
  const g = bs.groups.find(x => x.boardIds.includes(boardId))
  if (!g || type === 'element') return
  bs.setCardsType([g.id], type)
  if (type === 'prompt') { bs.renameGroup(g.id, 'Prompt'); bs.setGroupFlipped(g.id, true) }
}

/** A storyline starts as one point, not a box. */
export const placesPoint = (kind: PlaceKind) => kind === 'storyline'

function footprint(kind: PlaceKind, zoom: number): Footprint {
  switch (kind) {
    case 'viewer': return viewerFootprint(zoom)
    case 'browser': return freeNodeFootprint('list', zoom)
    case 'filmMixer': { const s = filmMixerSize(); return { w: s.width, h: s.height, dy: 0 } }
    case 'roughCut': { const s = roughCutSize(); return { w: s.width, h: s.height, dy: 0 } }
    case 'loopStrip': { const s = loopStripSize(zoom); return { w: s.width, h: s.height, dy: 0 } }
    // An effect is a card, made at a card's face size (utils/effectCards).
    case 'effect': { const s = cardFaceSize(zoom); return { w: s.w, h: s.h, dy: 0 } }
    case 'storyline': return { w: 0, h: 0, dy: 0 }
    case 'project': { const p = usePlacing.getState().project; const o = p ? outlineOf(p.prepared, zoom) : { w: 0, h: 0 }; return { w: o.w, h: o.h, dy: 0 } }
    case 'new': return newIsNote() ? freeNodeFootprint('note', zoom) : cardFootprint(zoom)
    default: return freeNodeFootprint(kind, zoom)
  }
}

export interface PlaceBox { left: number; top: number; w: number; h: number; dy: number }

/** Where the thing would land for a cursor at `at`, in canvas units: the
 *  box centred on the cursor, its corner pulled onto a dot, raised clear of
 *  any card it would hide under. The outline and the click both use this,
 *  so what you see is where it goes. */
export function placeBox(kind: PlaceKind, at: { cx: number; cy: number }, zoom: number, free: boolean): PlaceBox {
  const fp = footprint(kind, zoom)
  const step = dotStep(zoom)
  if (placesPoint(kind)) {
    // createStorylineAt puts its point on the nearest dot.
    return { left: Math.round(at.cx / step) * step, top: Math.round(at.cy / step) * step, w: 0, h: 0, dy: 0 }
  }
  let left = at.cx - fp.w / 2, top = at.cy - fp.h / 2
  if (!free) {
    // As a dragged card's corner (snapCardToDots): pulled onto a dot when
    // near one, never more than a sixth of the way to the next.
    const reach = Math.min(12 / zoom, step / 6)
    const pull = (v: number) => {
      const n = Math.round(v / step) * step
      return Math.abs(n - v) <= reach ? n : v
    }
    left = pull(left); top = pull(top)
  }
  // A project holds cards of its own: it lies among the cards, not above them.
  const isCard = (kind === 'new' && !newIsNote()) || kind === 'effect' || kind === 'project'
  if (!isCard && currentZone() === 'card') top = riseClearOfCards(left, top, fp.w, fp.h, zoom)
  return { left, top, w: fp.w, h: fp.h, dy: fp.dy }
}

/** Cards draw over tiles and Viewers. Move the box up past every card it
 *  overlaps, a small gap above, until it overlaps none. */
function riseClearOfCards(left: number, top: number, w: number, h: number, zoom: number): number {
  const { groups, boards } = useBoardsStore.getState()
  const rects = canvasObstacleGroups(groups, new Set())
    .map(g => cardVisualRect(g, boards, zoom)?.rect)
    .filter((r): r is NonNullable<typeof r> => !!r)
  const gap = 12 / zoom
  for (let i = 0; i < 64; i++) {
    const hit = rects.find(r => left < r.right && left + w > r.left && top < r.bottom && top + h > r.top)
    if (!hit) break
    top = hit.top - gap - h
  }
  return top
}

/** Make it, at the box. */
function placeAt(kind: PlaceKind, box: PlaceBox) {
  const at = { cx: box.left + box.w / 2, cy: box.top + box.h / 2 + box.dy }
  switch (kind) {
    case 'viewer': addViewerCentered(at); break
    case 'browser': addBrowserNode(at); break
    case 'filmMixer': openFilmMixer(at); break
    case 'roughCut': openRoughCut(at); break
    case 'loopStrip': createLoopStrip({ x: box.left, y: box.top }); break
    case 'storyline': createStorylineAt(at); break
    case 'new': {
      if (newIsNote()) { addFreeNodeCentered('note', at); break }
      const boardId = createCardOrBoardAt(at)
      const type = usePlacing.getState().cardType
      if (type) typeNewCard(boardId, type)
      break
    }
    // A 3D set comes with its card (utils/area3dCard).
    case 'area': bundleArea3dCard(addFreeNodeCentered('area', at)); break
    case 'project': {
      const p = usePlacing.getState().project
      if (!p) break
      const o = outlineOf(p.prepared, useCanvasStore.getState().zoom)
      useUndoCoordinator.getState().checkpoint()
      const placed = commitPrepared(p.prepared, box.left - o.x, box.top - o.y)
      // Selected, so it can be nudged as one at once.
      useBoardsStore.setState({ selectedGroupIds: placed.groups.filter(id => { const g = useBoardsStore.getState().groups.find(x => x.id === id); return !!g && !(g.deckAnchorId && g.deckAnchorId !== g.id && g.deckState && g.deckState !== 'open') }) })
      useFreeNodeStore.setState({ selectedIds: placed.tiles.filter(id => { const n = useFreeNodeStore.getState().nodes[id]; return !!n && !n.railDock && !n.cardRef }) })
      p.onPlaced?.(placed, box)
      break
    }
    case 'effect': break   // set down by the pointer handler, which knows what is under it
    default: addFreeNodeCentered(kind, at)
  }
}

/** Set tool `kind` down centred on canvas point `at`, as a click of the
 *  placing mouse there would (for a caller with no mouse: utils/agentDoor).
 *  The caller takes the undo checkpoint. */
export function placeToolAt(kind: Exclude<PlaceKind, 'new' | 'project'>, at: { cx: number; cy: number }): PlaceBox {
  const box = placeBox(kind, at, useCanvasStore.getState().zoom, true)
  placeAt(kind, box)
  return box
}

// ── The pointer ──

/** The canvas container: the box the tilt stages live in. */
function canvasHost(): Element | null {
  return document.querySelector('[data-tilt-stage="world"]')?.parentElement ?? null
}

/** Over the canvas itself (a card, a tile, bare ground), not a pinned panel,
 *  menu, HUD or the toolbar drawn over it. */
export function overCanvas(target: EventTarget | null): boolean {
  const el = target as Element | null
  const host = canvasHost()
  if (!el?.closest || !host || !host.contains(el)) return false
  if (el.closest('[data-pinned]')) return false
  return el === host || !!el.closest('[data-tilt-stage]')
}

/** The canvas point under the cursor, through the tilt when tilted. Null
 *  above the horizon. */
export function canvasPointUnder(clientX: number, clientY: number): { cx: number; cy: number } | null {
  const t = useTiltStore.getState()
  if (!isTilted(t)) return clientToCanvas(clientX, clientY)
  const host = canvasHost()
  if (!host) return null
  const r = host.getBoundingClientRect()
  const mx = r.left + r.width / 2, my = r.top + r.height / 2
  const g = unprojectTilt(clientX - mx, clientY - my, t.tilt, t.spin, t.shiftX, t.shiftY, 0, TILT_FAR)
  return g ? clientToCanvas(mx + g.x, my + g.y) : null
}

// Installed once, when this module loads, so they run before every other
// window listener (TiltLayer's re-sending, the canvas's rubber band): the
// press that places must reach nothing else. Idle, they return at once.
let eatUntilUp = false
if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', e => {
    if (!usePlacing.getState().kind || !e.isTrusted) return
    const { kind } = usePlacing.getState()
    const at = overCanvas(e.target) ? canvasPointUnder(e.clientX, e.clientY) : null
    // An effect over a loop strip: the strip marks where it would go in.
    const rail = kind === 'effect' && at && effectPlacer ? effectPlacer.rail(e.clientX, e.clientY) : null
    if (kind === 'effect') markRail(rail)
    usePlacing.setState({ at, free: e.ctrlKey, rail })
  }, true)
  window.addEventListener('pointerdown', e => {
    const { kind } = usePlacing.getState()
    if (!kind || !e.isTrusted || e.button !== 0) return
    if ((e.target as Element | null)?.closest?.('[data-top-icon-bar]')) return
    if (!overCanvas(e.target)) { cancelPlacing(); return }
    e.preventDefault()
    e.stopImmediatePropagation()
    eatUntilUp = true
    const at = canvasPointUnder(e.clientX, e.clientY)
    if (!at) return   // past the horizon: nothing to stand it on
    const zoom = useCanvasStore.getState().zoom
    const box = placeBox(kind, at, zoom, e.ctrlKey)
    if (kind === 'effect') {
      const { effect } = usePlacing.getState()
      // Somewhere it cannot go (over a Viewer): still held, try elsewhere.
      if (!effect || !effectPlacer || !effectPlacer.allowed(e.clientX, e.clientY)) return
      effectPlacer.make(effect, e.clientX, e.clientY, { cx: box.left + box.w / 2, cy: box.top + box.h / 2 })
    } else placeAt(kind, box)
    cancelPlacing()
  }, true)
  const eat = (e: Event) => {
    if (!eatUntilUp) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  window.addEventListener('pointerup', e => { if (eatUntilUp && e.isTrusted) { eat(e); setTimeout(() => { eatUntilUp = false }, 0) } }, true)
  window.addEventListener('click', eat, true)
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !usePlacing.getState().kind) return
    e.preventDefault()
    e.stopImmediatePropagation()
    cancelPlacing()
  }, true)
  // Ctrl pressed or let go without moving the mouse.
  const ctrl = (e: KeyboardEvent) => {
    if (e.key === 'Control' && usePlacing.getState().kind) usePlacing.setState({ free: e.type === 'keydown' })
  }
  window.addEventListener('keydown', ctrl, true)
  window.addEventListener('keyup', ctrl, true)
}
