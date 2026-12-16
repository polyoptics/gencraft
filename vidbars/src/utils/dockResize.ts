// dockResize.ts — cards docked to a tool stay docked while it is resized.
//
// What is docked is worked out from what touches (filmShots dockedCards), so a tool dragged smaller would leave its
// deck behind and lose it: a look mixer with no shots. Each side's cards go with that side instead, rigid.

import { useBoardsStore, type ProjectGroup } from '../store/boardsStore'
import { useCanvasStore } from '../store/canvasStore'
import type { FreeNodeData } from '../store/freeNodeStore'
import { cardTouchRect, HEADER_BAND_SLACK } from '../hooks/useCardDecks'
import { isHiddenDeckMember } from '../hooks/useCardDecks'
import { dockedCards } from './filmShots'
import { DOCK_TOLERANCE, rectsTouch, type Rect } from './viewportDocking'

type Side = 'top' | 'bottom' | 'left' | 'right'
type Box = { x: number; y: number; width: number; height: number }

const sideOf = (r: Rect, n: Box): Side => {
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2
  const past: [Side, number][] = [['bottom', cy - (n.y + n.height)], ['top', n.y - cy], ['left', n.x - cx], ['right', cx - (n.x + n.width)]]
  return past.reduce((a, b) => (b[1] > a[1] ? b : a))[0]
}

/** The least slide that leaves every card still reaching the edge [lo, hi] it sits along. */
const slide = (spans: [number, number][], lo: number, hi: number): number => {
  let least = -Infinity, most = Infinity
  for (const [a, b] of spans) {
    const keep = Math.min(b - a, hi - lo) * 0.1
    least = Math.max(least, lo + keep - b)
    most = Math.min(most, hi - keep - a)
  }
  return least > most ? (least + most) / 2 : Math.max(least, Math.min(most, 0))
}

/** Taken as a resize begins: call it with the tool's new box on every step. Null when nothing is docked. */
export function holdDocked(node: FreeNodeData): ((now: Box) => void) | null {
  if (node.pin) return null
  const { groups, boards } = useBoardsStore.getState(), zoom = useCanvasStore.getState().zoom
  const was: Box = { x: node.x, y: node.y, width: node.width, height: node.height }
  const cards = dockedCards(node, groups, boards)
  if (!cards.length) return null
  // (A closed deck's hidden cards are where its front card is, wherever they were last laid: they are not asked.)
  const rects = new Map<string, Rect>()
  for (const g of cards) {
    const t = g.pin || isHiddenDeckMember(g) ? null : cardTouchRect(g, boards, zoom)
    if (t) rects.set(g.id, { x: t.left, y: t.top, width: t.right - t.left, height: t.bottom - t.top })
  }
  // Cards touching each other are one deck and go as one, with the side most of those touching the tool are on.
  const side = new Map<string, Side>(), spans: Record<Side, [number, number][]> = { top: [], bottom: [], left: [], right: [] }
  for (const start of rects.keys()) {
    if (side.has(start)) continue
    const deck = [start], votes: Side[] = [], seen = new Set(deck), touching: Rect[] = []
    for (let k = 0; k < deck.length; k++) {
      const a = rects.get(deck[k])!
      if (rectsTouch({ ...a, y: a.y - HEADER_BAND_SLACK, height: a.height + HEADER_BAND_SLACK }, was, DOCK_TOLERANCE)) { votes.push(sideOf(a, was)); touching.push(a) }
      for (const [to, r] of rects) if (!seen.has(to) && rectsTouch(a, r, DOCK_TOLERANCE)) { seen.add(to); deck.push(to) }
    }
    if (!votes.length) continue
    const many = (s: Side) => votes.filter(v => v === s).length
    const s = votes.reduce((a, b) => (many(b) > many(a) ? b : a))
    for (const id of deck) side.set(id, s)
    // Where the deck reaches along that side: one of its cards there is enough to hold it.
    const flat = s === 'top' || s === 'bottom', at = touching.filter((_, n) => votes[n] === s)
    const from = (r: Rect) => (flat ? r.x : r.y), to = (r: Rect) => (flat ? r.x + r.width : r.y + r.height)
    spans[s].push([Math.min(...at.map(from)), Math.max(...at.map(to))])
  }
  const byId = new Map(cards.map(g => [g.id, g]))
  const sideFor = (g: ProjectGroup | undefined): Side => {
    for (let n = 0; g && n < 8; n++) {
      const s = side.get(g.id)
      if (s) return s
      g = g.deckAnchorId ? byId.get(g.deckAnchorId) : undefined
    }
    return side.values().next().value ?? 'bottom'
  }
  const held = cards.map(g => ({ id: g.id, x: g.originX, y: g.originY, side: sideFor(g) }))
  return now => {
    const by: Record<Side, { dx: number; dy: number }> = {
      bottom: { dx: slide(spans.bottom, now.x, now.x + now.width), dy: now.y + now.height - was.y - was.height },
      top: { dx: slide(spans.top, now.x, now.x + now.width), dy: now.y - was.y },
      left: { dx: now.x - was.x, dy: slide(spans.left, now.y, now.y + now.height) },
      right: { dx: now.x + now.width - was.x - was.width, dy: slide(spans.right, now.y, now.y + now.height) },
    }
    useBoardsStore.getState().setGroupPosBatch(held.map(h => ({ groupId: h.id, originX: h.x + by[h.side].dx, originY: h.y + by[h.side].dy })))
  }
}
