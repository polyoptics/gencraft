// pieceFrames.ts — frames: a named box round a piece of work on the canvas
// (Brian 2026-12-08: "bring bits and pieces into a canvas ... bring it in,
// look at it, work with it ... and then sort of put it back").
//
// A saved project set down on the canvas gets a frame, tied to the project
// it came from. ONE RULE for what a frame holds: whatever lies inside it. A
// card or tile whose middle is in the box is in the frame; drag it out and
// it is not. Nothing is stored about who belongs, so there is nothing to go
// stale and nothing to remember.
//
// "Save back" writes what is in the frame over the frame's saved project,
// by the same rule as Export to new project (utils/exportSelection): what is
// in the frame, plus everything it points at. The canvas is not changed.

import { create } from 'zustand'
import { useBoardsStore, type ProjectGroup } from '../store/boardsStore'
import { useFreeNodeStore, type PieceFrame } from '../store/freeNodeStore'
import { useCanvasStore } from '../store/canvasStore'
import { allUnder, isPutAway } from './deckTree'
import { cardRectAt, tileShows, type Rect } from './projectOutline'
import type { ExportPick } from './exportSelection'

/** Room left round a project when its frame is made, canvas units. */
export const FRAME_PAD = 160
/** A frame is never pulled smaller than this, canvas units. */
export const FRAME_MIN = 240

/** Whether frames are drawn: a look, kept for this window. */
const SHOW_KEY = 'vidbars.frames.show'
export const useFrameUi = create<{ show: boolean; setShow: (show: boolean) => void }>(set => ({
  show: typeof localStorage === 'undefined' || localStorage.getItem(SHOW_KEY) !== '0',
  setShow: show => { try { localStorage.setItem(SHOW_KEY, show ? '1' : '0') } catch { /* private window */ } set({ show }) },
}))

const middleIn = (r: Rect, f: Rect) => {
  const mx = r.x + r.w / 2, my = r.y + r.h / 2
  return mx >= f.x && mx <= f.x + f.w && my >= f.y && my <= f.y + f.h
}

/** What lies in a frame now: the cards and tiles drawn inside it. */
export function frameHolds(f: Rect): ExportPick {
  const { groups, boards } = useBoardsStore.getState()
  const zoom = useCanvasStore.getState().zoom
  const cards = groups.filter(g => !g.pin && !isPutAway(g) && middleIn(cardRectAt(g, boards, zoom), f)).map(g => g.id)
  const tiles = Object.values(useFreeNodeStore.getState().nodes)
    .filter(n => tileShows(n) && middleIn({ x: n.x, y: n.y, w: n.width, h: n.height }, f)).map(n => n.id)
  return { cards, tiles }
}

/** Everything that moves when a frame is moved: what it holds, the cards
 *  put away under those, the tiles put away or docked on those, and the
 *  frames wholly inside it. */
export function frameCarries(f: PieceFrame): { groups: ProjectGroup[]; tiles: string[]; frames: PieceFrame[] } {
  const held = frameHolds(f)
  const all = useBoardsStore.getState().groups
  const groups = new Map<string, ProjectGroup>()
  for (const id of held.cards) {
    const g = all.find(x => x.id === id)
    if (!g) continue
    groups.set(g.id, g)
    for (const u of allUnder(g.id, all)) groups.set(u.id, u)
  }
  const nodes = Object.values(useFreeNodeStore.getState().nodes)
  const tiles = new Set(held.tiles)
  for (const n of nodes) {
    if (n.pin) continue
    if (n.tileDeck && tiles.has(n.tileDeck.anchor)) tiles.add(n.id)
    if (n.railDock && tiles.has(n.railDock.railId)) tiles.add(n.id)
  }
  const frames = Object.values(useFreeNodeStore.getState().frames).filter(o =>
    o.id !== f.id && o.x >= f.x && o.y >= f.y && o.x + o.w <= f.x + f.w && o.y + o.h <= f.y + f.h)
  return { groups: [...groups.values()], tiles: [...tiles], frames }
}

/** A frame round `box` (canvas units), for a saved project just set down. */
export function addFrameRound(box: Rect, name: string, project?: { file: string; name: string }): string {
  const id = crypto.randomUUID()
  useFreeNodeStore.getState().setFrame(id, {
    id, name, project,
    x: box.x - FRAME_PAD, y: box.y - FRAME_PAD, w: box.w + FRAME_PAD * 2, h: box.h + FRAME_PAD * 2,
  })
  return id
}

/** A frame being dragged: where everything it carries began. */
export interface FrameMove {
  frame: PieceFrame
  groups: { id: string; x: number; y: number }[]
  tiles: { id: string; x: number; y: number }[]
  frames: PieceFrame[]
}
export function beginFrameMove(f: PieceFrame): FrameMove {
  const c = frameCarries(f)
  const nodes = useFreeNodeStore.getState().nodes
  return {
    frame: f,
    groups: c.groups.map(g => ({ id: g.id, x: g.originX, y: g.originY })),
    tiles: c.tiles.map(id => ({ id, x: nodes[id].x, y: nodes[id].y })),
    frames: c.frames,
  }
}
/** The frame and all it carries, (dx, dy) from where the drag began. */
export function applyFrameMove(m: FrameMove, dx: number, dy: number) {
  useBoardsStore.getState().setGroupPosBatch(m.groups.map(g => ({ groupId: g.id, originX: g.x + dx, originY: g.y + dy })))
  useFreeNodeStore.setState(s => {
    const nodes = { ...s.nodes }
    for (const t of m.tiles) if (nodes[t.id]) nodes[t.id] = { ...nodes[t.id], x: t.x + dx, y: t.y + dy }
    const frames = { ...s.frames }
    for (const f of [m.frame, ...m.frames]) if (frames[f.id]) frames[f.id] = { ...frames[f.id], x: f.x + dx, y: f.y + dy }
    return { nodes, frames }
  })
}
