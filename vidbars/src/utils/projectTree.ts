// projectTree.ts — how the saved projects are arranged in the Templates
// list: folders, what lies in each, and the order (Brian 2026-12-08: "pick
// things from the template projects list and make a folder structure, group
// them, and reorder them").
//
// The arrangement is one small list kept beside the saves
// (/api/snapshots/tree). The saved project files never move and are never
// touched by it: a folder here is a heading in the list, not a folder on
// disk, so nothing else that reads the saves can be broken by tidying.
//
// The list is flat and in order. An item names its parent folder; the order
// of the items under one parent is their order in the list.

import { create } from 'zustand'

export type TreeItem =
  | { t: 'folder'; id: string; name: string; parent: string | null; open: boolean }
  | { t: 'project'; file: string; parent: string | null }

export const keyOf = (i: TreeItem) => (i.t === 'folder' ? `f:${i.id}` : `p:${i.file}`)
export const folderKey = (id: string) => `f:${id}`

/** A row of the list as drawn: an item and how deep it lies. */
export interface TreeRow { item: TreeItem; key: string; depth: number; count?: number }

/** The folder and everything under it, as folder ids. */
export function foldersUnder(items: TreeItem[], id: string): Set<string> {
  const out = new Set([id])
  for (let grew = true; grew;) {
    grew = false
    for (const i of items) if (i.t === 'folder' && i.parent && out.has(i.parent) && !out.has(i.id)) { out.add(i.id); grew = true }
  }
  return out
}

/** The list made to agree with the saved projects there are: a project no
 *  longer saved is dropped, one saved since is put at the top, and anything
 *  in a folder that is gone lies loose. `files` newest first. */
export function reconcile(items: TreeItem[], files: string[]): TreeItem[] {
  const there = new Set(files)
  const folders = new Set(items.flatMap(i => i.t === 'folder' ? [i.id] : []))
  const kept = items
    .filter(i => i.t === 'folder' || there.has(i.file))
    .map(i => (i.parent && !folders.has(i.parent) ? { ...i, parent: null } : i))
  const listed = new Set(kept.flatMap(i => i.t === 'project' ? [i.file] : []))
  const fresh: TreeItem[] = files.filter(f => !listed.has(f)).map(file => ({ t: 'project', file, parent: null }))
  const same = fresh.length === 0 && kept.length === items.length && kept.every((k, n) => k === items[n])
  return same ? items : [...fresh, ...kept]
}

/** The rows to draw, top to bottom: each folder, then (when open) what is in
 *  it. `count` on a folder: the projects anywhere under it. */
export function rowsOf(items: TreeItem[]): TreeRow[] {
  const by = new Map<string | null, TreeItem[]>()
  for (const i of items) by.set(i.parent, [...(by.get(i.parent) ?? []), i])
  const count = (id: string): number =>
    (by.get(id) ?? []).reduce((n, i) => n + (i.t === 'project' ? 1 : count(i.id)), 0)
  const out: TreeRow[] = []
  const walk = (parent: string | null, depth: number) => {
    for (const item of by.get(parent) ?? []) {
      if (item.t === 'folder') {
        out.push({ item, key: keyOf(item), depth, count: count(item.id) })
        if (item.open) walk(item.id, depth + 1)
      } else out.push({ item, key: keyOf(item), depth })
    }
  }
  walk(null, 0)
  return out
}

/** Where a drop goes: into `parent` (null: loose), before the item `before`
 *  there, or at the end. */
export interface TreeSpot { parent: string | null; before: string | null }

/** Can these go there? A folder cannot go into itself or what is under it. */
export function canMove(items: TreeItem[], keys: string[], spot: TreeSpot): boolean {
  if (!spot.parent) return true
  for (const i of items) {
    if (i.t === 'folder' && keys.includes(keyOf(i)) && foldersUnder(items, i.id).has(spot.parent)) return false
  }
  return true
}

/** The items `keys`, in their listed order, moved to `spot`. */
export function moveItems(items: TreeItem[], keys: string[], spot: TreeSpot): TreeItem[] {
  if (!canMove(items, keys, spot)) return items
  const moving = new Set(keys)
  const moved = items.filter(i => moving.has(keyOf(i))).map(i => ({ ...i, parent: spot.parent }))
  if (moved.length === 0) return items
  const rest = items.filter(i => !moving.has(keyOf(i)))
  // Dropped before one of the things being moved: before the next that stays.
  let before = spot.before
  if (before && moving.has(before)) {
    const sibs = items.filter(i => i.parent === spot.parent)
    const from = sibs.findIndex(i => keyOf(i) === before)
    before = sibs.slice(from + 1).map(keyOf).find(k => !moving.has(k)) ?? null
  }
  const at = before ? rest.findIndex(i => keyOf(i) === before) : -1
  return at < 0 ? [...rest, ...moved] : [...rest.slice(0, at), ...moved, ...rest.slice(at)]
}

/** A new folder at `spot`, holding `keys` (none: empty). Returns its id. */
export function addFolder(items: TreeItem[], name: string, spot: TreeSpot, keys: string[] = []): { items: TreeItem[]; id: string } {
  const id = crypto.randomUUID()
  const folder: TreeItem = { t: 'folder', id, name, parent: spot.parent, open: true }
  const at = spot.before ? items.findIndex(i => keyOf(i) === spot.before) : -1
  const withFolder = at < 0 ? [folder, ...items] : [...items.slice(0, at), folder, ...items.slice(at)]
  return { items: keys.length ? moveItems(withFolder, keys, { parent: id, before: null }) : withFolder, id }
}

/** Take a folder away. What was in it lies where the folder lay: nothing
 *  saved is ever deleted by this. */
export function removeFolder(items: TreeItem[], id: string): TreeItem[] {
  const folder = items.find(i => i.t === 'folder' && i.id === id)
  if (!folder) return items
  const inside = items.filter(i => i.parent === id).map(i => ({ ...i, parent: folder.parent }))
  const rest = items.filter(i => i.parent !== id)
  const at = rest.findIndex(i => i === folder)
  return [...rest.slice(0, at), ...inside, ...rest.slice(at + 1)]
}

export const patchFolder = (items: TreeItem[], id: string, patch: { name?: string; open?: boolean }): TreeItem[] =>
  items.map(i => (i.t === 'folder' && i.id === id ? { ...i, ...patch } : i))

interface TreeState {
  items: TreeItem[]
  loaded: boolean
  load: () => Promise<void>
  /** The new arrangement, kept at once. */
  set: (items: TreeItem[]) => void
}

export const useProjectTree = create<TreeState>((set, get) => ({
  items: [],
  loaded: false,
  async load() {
    try {
      const data = await (await fetch('/api/snapshots/tree')).json() as { items?: TreeItem[] }
      const items = (Array.isArray(data.items) ? data.items : []).filter(i =>
        i && (i.t === 'folder' ? typeof i.id === 'string' : i.t === 'project' && typeof i.file === 'string'))
      set({ items, loaded: true })
    } catch { set({ loaded: true }) }
  },
  set(items) {
    if (items === get().items) return
    set({ items })
    // Only once what was kept has been read: never write an empty list over it.
    if (!get().loaded) return
    fetch('/api/snapshots/tree', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 1, items }) }).catch(() => {})
  },
}))
