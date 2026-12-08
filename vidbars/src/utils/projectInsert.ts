/**
 * A saved project (or part of one) set down on the canvas without replacing
 * what is there: copies under fresh ids, so the same project can be set
 * down any number of times beside itself.
 *
 * ONE route for every way in (prepareSnapshot, then commitPrepared):
 * Templates' place button, a card dragged out of the Card Browser's SAVED
 * list, a cabinet drawer. With `keepDecks` the copy is whole: decks stay
 * decks, links stay links, and every card, tile, block or element the copy
 * names is the copy's own (swapIdsDeep), never the one it was copied from.
 */
import type { Bar } from '../types/bar'
import type { BoardData, ProjectGroup } from '../store/boardsStore'
import type { FreeNodeData, PieceFrame } from '../store/freeNodeStore'
import { useBoardsStore } from '../store/boardsStore'
import { useFreeNodeStore } from '../store/freeNodeStore'
import { remapRefs } from './linkTargets'
import { applyKeep, type CardKeep } from './cardKeep'
import { isPanelType } from './componentLinks'

/**
 * Snapshot shape — matches what `getCurrentSnapshot` produces in TemplateMenu.
 * Loosely typed because the source is a JSON file written by a possibly-older
 * version of the app.
 */
export interface ProjectSnapshot {
  projectName?: string
  bars?: Record<string, Bar>          // primary board's bars
  rootIds?: string[]                  // primary board's rootIds
  extraBoards?: BoardData[]
  boardOrder?: string[]
  groups?: ProjectGroup[]
  freeNodes?: Record<string, FreeNodeData>
  /** Frames round pieces of work (utils/pieceFrames). */
  frames?: Record<string, PieceFrame>
  /** What is kept beside the cards (utils/cardKeep). */
  keep?: CardKeep
  // Other fields (pan/zoom/etc) intentionally ignored for insert.
}

/**
 * Remap parent/child IDs inside a single board's bars using the given map.
 * Returns a NEW bars object — does not mutate input.
 */
function remapBars(
  bars: Record<string, Bar>,
  barIdMap: Map<string, string>,
  refMaps?: RefMaps,
): Record<string, Bar> {
  const out: Record<string, Bar> = {}
  for (const [oldId, bar] of Object.entries(bars)) {
    const newId = barIdMap.get(oldId) ?? oldId
    out[newId] = {
      ...bar,
      id: newId,
      parentId: bar.parentId ? (barIdMap.get(bar.parentId) ?? null) : null,
      children: bar.children.map(cid => barIdMap.get(cid) ?? cid),
      // Link references have to be remapped like every other id in here. A
      // spread carries them through pointing at the ORIGINAL document, and
      // because ids like 'primary' and 'root-bar' are reused, that is not a
      // dead link — it silently attaches to whatever already owns that name.
      ...(refMaps ? { linkedRefs: remapRefs(bar.linkedRefs, refMaps) } : {}),
    }
  }
  return out
}

/** An id as the app mints them. Only these are swapped wherever they turn
 *  up: older ids are plain words ('primary', 'root-bar') that ordinary text
 *  can hold too, and are remapped only in the fields known to carry them. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
/** Longer than any name of a thing: a picture or a page of text, left alone. */
const MAX_NAME = 2000

/** `v` with every id in `map` swapped for what it maps to, wherever it is
 *  written: as a value, inside one ('card:<id>'), or as an entry's name.
 *  This is what makes a copy name its OWN cards, tiles and blocks instead of
 *  the ones it was copied from. Unchanged parts are handed back as they are. */
export function swapIdsDeep<T>(v: T, map: Map<string, string>): T {
  if (typeof v === 'string') {
    if (v.length < 36 || v.length > MAX_NAME || v.startsWith('data:')) return v
    return v.replace(UUID, id => map.get(id) ?? id) as unknown as T
  }
  if (Array.isArray(v)) {
    let same = true
    const out = v.map(x => { const y = swapIdsDeep(x, map); if (y !== x) same = false; return y })
    return same ? v : out as unknown as T
  }
  if (!v || typeof v !== 'object') return v
  let same = true
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) {
    const y = swapIdsDeep(x, map), nk = swapIdsDeep(k, map)
    if (y !== x || nk !== k) same = false
    out[nk] = y
  }
  return same ? v : out as T
}

type RefMaps = {
  groupIdMap: Map<string, string>
  boardIdMap: Map<string, string>
  barIdMap: Map<string, string>
}

/** What ties a card to a deck; dropped when the deck's front did not come. */
const DECK_TIES = ['deckState', 'deckAnchorId', 'deckOffsetX', 'deckOffsetY', 'deckFaceCard', 'deckInside',
  'nestedDeck', 'deckLastFront', 'deckLock', 'deckKeep'] as const

/** A saved project made ready to go onto the canvas: copies under fresh ids,
 *  naming one another, still at the places they were saved at. Nothing is on
 *  the canvas yet (utils/projectOutline measures this; commitPrepared sets
 *  it down). */
export interface Prepared {
  groups: ProjectGroup[]
  boards: BoardData[]
  nodes: FreeNodeData[]
  frames: PieceFrame[]
  keep?: CardKeep
  groupIdMap: Map<string, string>
  tileIdMap: Map<string, string>
}

/** What was set down: the new cards and tiles, in the saved order. */
export interface Placed { groups: string[]; tiles: string[] }

/**
 * THE way a saved project (or part of one) becomes things on the canvas.
 * Every route in uses it: Templates' "+", a card dragged out of the Card
 * Browser's SAVED list, a cabinet drawer.
 *
 * `keepDecks`: the copy stays as it was saved. Its decks stay decks, its
 * card-to-card links stay, and every card, tile or block it names is its own
 * copy of it. Anything it names that did not come is left naming nothing of
 * the copy's. Without it (a lone card out of a cabinet): decks and
 * card-to-card links are cleared.
 */
export function prepareSnapshot(
  snapshot: ProjectSnapshot,
  opts: { keepDecks?: boolean } = {},
  /** Where a project with boards but no card gets its card. */
  looseY = 0,
): Prepared {
  // ── 1. Build ID maps ────────────────────────────────────────
  const boardIdMap = new Map<string, string>()
  const barIdMap = new Map<string, string>()
  const groupIdMap = new Map<string, string>()

  // The snapshot's "primary" content needs a fresh board ID — primary is
  // a reserved slot we don't want to overwrite during insert.
  boardIdMap.set('primary', crypto.randomUUID())

  // Remap bars from primary
  for (const bid of Object.keys(snapshot.bars ?? {})) {
    barIdMap.set(bid, crypto.randomUUID())
  }

  // Remap extra boards + their bars
  for (const board of snapshot.extraBoards ?? []) {
    boardIdMap.set(board.id, crypto.randomUUID())
    for (const bid of Object.keys(board.bars ?? {})) {
      barIdMap.set(bid, crypto.randomUUID())
    }
  }

  // Remap groups
  const sourceGroups = snapshot.groups ?? []
  for (const g of sourceGroups) {
    groupIdMap.set(g.id, crypto.randomUUID())
  }

  /** Every id map in one bag, for rewriting link references below. */
  const refMaps: RefMaps = { groupIdMap, boardIdMap, barIdMap }

  // ── 2. Build new boards ─────────────────────────────────────
  let newBoards: BoardData[] = []

  // Primary → becomes a fresh extra board
  if (snapshot.bars && Object.keys(snapshot.bars).length > 0) {
    const primaryNewId = boardIdMap.get('primary')!
    const remappedBars = remapBars(snapshot.bars, barIdMap, opts.keepDecks ? refMaps : undefined)
    const remappedRootIds = (snapshot.rootIds ?? []).map(rid => barIdMap.get(rid) ?? rid)
    newBoards.push({
      id: primaryNewId,
      projectName: snapshot.projectName ?? '',
      color: '#5b8dd9',
      nleRow: 0,
      nleX: 0,
      bars: remappedBars,
      rootIds: remappedRootIds,
      viewerBarId: null,
      selectedIds: [],
      savedCollapsedState: null,
      pristine: true,
      boardScale: 1,
      layers: {
        card: { heroImage: null, summary: '', text: '' },
        block: { thumbnail: null, label: '', text: '' },
      },
    })
  }

  // Extra boards → fresh IDs, fresh bar IDs, transient state cleared
  for (const board of snapshot.extraBoards ?? []) {
    const newId = boardIdMap.get(board.id)!
    newBoards.push({
      ...board,
      id: newId,
      linkedRefs: remapRefs(board.linkedRefs, refMaps),
      bars: remapBars(board.bars ?? {}, barIdMap, refMaps),
      rootIds: (board.rootIds ?? []).map(rid => barIdMap.get(rid) ?? rid),
      viewerBarId: null,
      selectedIds: [],
      savedCollapsedState: null,
    })
  }

  // ── 3. Build new groups ─────────────────────────────────────
  let newGroups: ProjectGroup[] = sourceGroups.map(g => {
    const next: ProjectGroup = {
      ...g,
      id: groupIdMap.get(g.id)!,
      // Remap board IDs — including the snapshot's "primary" → its new UUID.
      boardIds: g.boardIds.map(bid => boardIdMap.get(bid) ?? bid),
      // Clear cross-group state that may not survive remap cleanly. Inserted
      // groups start as fresh standalone copies; user can re-link manually.
      deckState: undefined,
      deckAnchorId: undefined,
      deckOffsetX: undefined,
      deckOffsetY: undefined,
      nestedDeck: undefined,
      ghostSlots: undefined,
      linkedGroupIds: [],
      // Card-to-card links are dropped above by policy (this comment block's
      // "user can re-link manually"). Block and element references are kept
      // where BOTH ends came along in the snapshot, since those are internal to
      // the copy and survive remap exactly; anything pointing outside is
      // dropped rather than left aimed at the original document.
      linkedRefs: remapRefs(g.linkedRefs, refMaps),
      ...(opts.keepDecks ? {
        deckState: g.deckState,
        deckAnchorId: g.deckAnchorId && groupIdMap.get(g.deckAnchorId),
        deckOffsetX: g.deckOffsetX,
        deckOffsetY: g.deckOffsetY,
        nestedDeck: g.nestedDeck,
        ghostSlots: g.ghostSlots?.flatMap(sl => groupIdMap.has(sl.cardId) ? [{ ...sl, cardId: groupIdMap.get(sl.cardId)! }] : []),
        linkedGroupIds: (g.linkedGroupIds ?? []).flatMap(id => groupIdMap.has(id) ? [groupIdMap.get(id)!] : []),
        faceBoardId: g.faceBoardId && boardIdMap.get(g.faceBoardId),
        deckFaceCard: g.deckFaceCard && groupIdMap.get(g.deckFaceCard),
        railSource: g.railSource && groupIdMap.get(g.railSource),
      } : {}),
    }
    if (!opts.keepDecks) return next
    const own = next as unknown as Record<string, unknown>
    // A copy is never pinned to the screen, nor marked as just made: it is
    // set down on the canvas, by hand.
    for (const k of ['pin', 'home', 'pinnedLayer', 'isNew']) delete own[k]
    // Put away under a card that did not come: a loose card, not one hidden
    // under nothing.
    if (g.deckAnchorId && g.deckAnchorId !== g.id && !groupIdMap.has(g.deckAnchorId)) for (const k of DECK_TIES) delete own[k]
    return next
  })

  // If the snapshot had no groups but did have boards, wrap them in a default
  // group so they don't end up orphaned.
  if (newGroups.length === 0 && newBoards.length > 0) {
    newGroups.push({
      id: crypto.randomUUID(),
      name: snapshot.projectName || 'Imported',
      color: '#5b8dd9',
      boardIds: newBoards.map(b => b.id),
      cardHeroImage: null,
      cardSummary: '',
      cardText: '',
      cardHeaderText: snapshot.projectName || '',
      originX: 0,
      originY: looseY,
    })
  }

  // ── 4. Free nodes (fresh IDs) ───────────────────────────────
  const sourceNodes = Object.values(snapshot.freeNodes ?? {})
    // A panel pinned to the screen (the saved window's own Card Browser, a
    // pool, a pad) is that window's furniture, not part of the project: a
    // copy set down among other work does not bring a second one.
    .filter(n => !(opts.keepDecks && n.pin && isPanelType(n.type)))
  // Ids minted up front, so a card docked on a loop strip can follow its
  // rail (railDock.railId) into the copy. Only to a rail that came along AS
  // a rail: anything else would leave the card docked on nothing.
  const nodeIdMap = new Map(sourceNodes.map(n => [n.id, crypto.randomUUID()]))
  const railIds = new Set(sourceNodes.filter(n => n.type === 'rail' && n.rail).map(n => n.id))
  let newNodes: FreeNodeData[] = sourceNodes.map(node => {
    const newId = nodeIdMap.get(node.id)!
    // Strip `pin`: an inserted project must never silently pin objects
    // over the user's own UI, and shifting a SCREEN anchor by a canvas
    // delta is meaningless anyway. Strip `tileDeck` too, as groups clear
    // their deck fields above: ids are re-minted WITHOUT remapping, so
    // its anchor would name a node that is not in this document — the
    // inserted tiles simply arrive open.
    const { pin: _drop, home: wasAt, ...rest } = node as typeof node & { pin?: unknown }
    // Pinned when it was saved: it lies where it was pinned from.
    if (node.pin && wasAt) Object.assign(rest, { x: wasAt.x, y: wasAt.y, width: wasAt.width, height: wasAt.height })
    // Loop strips: a docked card re-anchors to its rail's new id (same
    // slot ids — they live in the rail's own `rail`, which came along),
    // and the rail lays it out again. A card whose rail did not come is
    // a plain tile, at its own size. Never still `lifted`: no drag is in
    // flight in this document.
    const d = rest.railDock
    const docked = d && railIds.has(d.railId)
      ? { railDock: { ...d, railId: nodeIdMap.get(d.railId)!, lifted: undefined } }
      : d
        ? { railDock: undefined, width: d.prevW ?? rest.width, height: d.prevH ?? rest.height }
        : {}
    return {
      ...rest, id: newId, tileDeck: undefined, ...docked,
      ...(opts.keepDecks ? {
        tileDeck: rest.tileDeck && nodeIdMap.has(rest.tileDeck.anchor) ? { ...rest.tileDeck, anchor: nodeIdMap.get(rest.tileDeck.anchor)! } : undefined,
        cardRef: rest.cardRef && groupIdMap.get(rest.cardRef),
      } : {}),
    } as FreeNodeData
  })

  // ── 5. The copy names its own ───────────────────────────────
  // Every other way one thing names another (a chart's cards, a scene's, a
  // Model detail's card, who reports to whom, a linked copy's own card, a
  // storyline's dots, a rough cut's clips, what a 3D set stands on): the new
  // id wherever the old one is written.
  if (opts.keepDecks) {
    const all = new Map<string, string>()
    for (const m of [groupIdMap, boardIdMap, barIdMap, nodeIdMap]) for (const [k, v] of m) all.set(k, v)
    newGroups = newGroups.map(g => swapIdsDeep(g, all))
    newBoards = newBoards.map(b => swapIdsDeep(b, all))
    newNodes = newNodes.map(n => swapIdsDeep(n, all))
  }

  // Its frames come as frames, under ids of their own.
  const frames = opts.keepDecks ? Object.values(snapshot.frames ?? {}).map(f => ({ ...f, id: crypto.randomUUID() })) : []

  return { groups: newGroups, boards: newBoards, nodes: newNodes, frames, keep: snapshot.keep, groupIdMap, tileIdMap: nodeIdMap }
}

/** Set a prepared project down on the canvas, moved by (dx, dy) from where
 *  it was saved. The caller takes the undo checkpoint. */
export function commitPrepared(p: Prepared, dx: number, dy: number): Placed {
  useBoardsStore.setState(s => {
    const updatedBoards = { ...s.boards }
    for (const b of p.boards) updatedBoards[b.id] = b
    return {
      boards: updatedBoards,
      boardOrder: [...s.boardOrder, ...p.boards.map(b => b.id)],
      groups: [...s.groups, ...p.groups.map(g => ({ ...g, originX: (g.originX ?? 0) + dx, originY: (g.originY ?? 0) + dy }))],
    }
  })
  if (p.nodes.length || p.frames.length) {
    useFreeNodeStore.setState(s => {
      const updated = { ...s.nodes }
      for (const n of p.nodes) updated[n.id] = { ...n, x: (n.x ?? 0) + dx, y: (n.y ?? 0) + dy }
      const frames = { ...s.frames }
      for (const f of p.frames) frames[f.id] = { ...f, x: f.x + dx, y: f.y + dy }
      return { nodes: updated, frames }
    })
  }
  // What is kept beside the cards, under their new ids.
  applyKeep(p.keep, id => p.groupIdMap.get(id), id => p.tileIdMap.get(id))
  return { groups: p.groups.map(g => g.id), tiles: p.nodes.map(n => n.id) }
}

/**
 * Insert the given snapshot so its topmost card lands at `targetY`. Returns
 * the IDs of the inserted cards, in the snapshot's order.
 */
export function insertProjectSnapshot(
  snapshot: ProjectSnapshot,
  targetY: number,
  /** keepDecks: see prepareSnapshot. */
  opts: { keepDecks?: boolean } = {},
): string[] {
  // Find the topmost source group; everything shifts down by (targetY - that).
  const sourceGroups = snapshot.groups ?? []
  const sourceMinY = sourceGroups.length > 0
    ? Math.min(...sourceGroups.map(g => g.originY ?? 0))
    : 0
  const dy = targetY - sourceMinY
  return commitPrepared(prepareSnapshot(snapshot, opts, sourceMinY), 0, dy).groups
}
