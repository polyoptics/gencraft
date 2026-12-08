// projectOutline.ts — the footprint of a saved project before it is on the
// canvas: where each of its cards and tiles will lie, and the box round all
// of them. The placing outline (components/Canvas/PlaceGhost) draws it and
// the click sets the project down in it, so what is seen is where it lands.
//
// Cards are measured by the canvas's own card rect (cardScreenRect), so the
// outline cannot disagree with the card that is then drawn. A card's header
// strip is a screen size, so in canvas units the outline depends on the zoom.

import type { ProjectGroup, BoardData } from '../store/boardsStore'
import { useBoardsStore } from '../store/boardsStore'
import { useFreeNodeStore, type FreeNodeData } from '../store/freeNodeStore'
import { cardScreenRect } from '../components/Layers/CardLayer'
import { canvasObstacleGroups } from '../hooks/useCardDecks'
import { isPutAway } from './deckTree'
import type { Prepared } from './projectInsert'

export interface Rect { x: number; y: number; w: number; h: number }
export interface OutlinePart extends Rect { color: string; kind: 'card' | 'tile' }
export interface Outline extends Rect { parts: OutlinePart[] }

/** A card's rect in canvas units at `zoom`, header strip included. */
export function cardRectAt(g: ProjectGroup, boards: Record<string, BoardData>, zoom: number): Rect {
  const r = cardScreenRect(g, boards, { x: 0, y: 0 }, zoom)
  // A card with nothing on it yet has no face to measure: a card's worth.
  if (!r) return { x: g.originX ?? 0, y: g.originY ?? 0, w: 400, h: 300 }
  return { x: r.screenLeft / zoom, y: r.screenTop / zoom, w: r.screenWidth / zoom, h: r.screenHeight / zoom }
}

/** A tile that is drawn at its own x/y: not one a loop strip lays out, not a
 *  card's stand-in on a strip, not one put away in a closed tile deck. */
export const tileShows = (n: FreeNodeData) =>
  !n.pin && !n.railDock && !n.cardRef && !(n.tileDeck && n.tileDeck.anchor !== n.id)

const boxOf = (parts: Rect[]): Rect => {
  if (parts.length === 0) return { x: 0, y: 0, w: 480, h: 320 }
  const x = Math.min(...parts.map(p => p.x)), y = Math.min(...parts.map(p => p.y))
  return { x, y, w: Math.max(...parts.map(p => p.x + p.w)) - x, h: Math.max(...parts.map(p => p.y + p.h)) - y }
}

/** The outline of cards and tiles as they lie, in canvas units at `zoom`. */
export function outlineOfThings(groups: ProjectGroup[], boards: Record<string, BoardData>, nodes: FreeNodeData[], zoom: number): Outline {
  const parts: OutlinePart[] = []
  // The cards put away in a closed deck lie under its front.
  for (const g of groups) if (!isPutAway(g) && !g.pin) parts.push({ ...cardRectAt(g, boards, zoom), color: g.color || '#5b8dd9', kind: 'card' })
  for (const n of nodes) if (tileShows(n)) parts.push({ x: n.x, y: n.y, w: n.width, h: n.height, color: n.color || '#1e2235', kind: 'tile' })
  return { ...boxOf(parts), parts }
}

const made = new WeakMap<Prepared, { zoom: number; outline: Outline }>()
/** The outline of a prepared project, where it was saved. */
export function outlineOf(p: Prepared, zoom: number): Outline {
  const had = made.get(p)
  if (had && had.zoom === zoom) return had.outline
  const boards = Object.fromEntries(p.boards.map(b => [b.id, b]))
  const outline = outlineOfThings(p.groups, boards, p.nodes, zoom)
  made.set(p, { zoom, outline })
  return outline
}

let seen: { groups: unknown; nodes: unknown; zoom: number; rects: Rect[] } | null = null
/** What is on the canvas now that a thing set down could land on: every
 *  card that is on it and every tile, in canvas units at `zoom`. */
export function canvasRects(zoom: number): Rect[] {
  const { groups, boards } = useBoardsStore.getState()
  const nodes = useFreeNodeStore.getState().nodes
  if (seen && seen.groups === groups && seen.nodes === nodes && seen.zoom === zoom) return seen.rects
  const rects: Rect[] = canvasObstacleGroups(groups, new Set()).filter(g => !isPutAway(g)).map(g => cardRectAt(g, boards, zoom))
  for (const n of Object.values(nodes)) if (tileShows(n)) rects.push({ x: n.x, y: n.y, w: n.width, h: n.height })
  seen = { groups, nodes, zoom, rects }
  return rects
}

export const rectsOverlap = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
