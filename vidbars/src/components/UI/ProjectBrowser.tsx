// ProjectBrowser — the saved projects in the Templates menu, as a list you
// arrange (Brian 2026-12-08: "pick things from the template projects list
// and make a folder structure, group them, and reorder them").
//
// Folders hold projects and other folders, to any depth. Rows are dragged to
// reorder them or to put them in a folder; several can be picked (Ctrl,
// Shift) and moved, or gathered into a new folder, at once. The arrangement
// is the list's own (utils/projectTree): the saved files never move.
//
// Nothing here shifts while it is used: the list is a fixed size and
// scrolls, every row is a fixed height, its buttons are always there, and a
// drag is shown by a line laid over the list, not by rows making room.

import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useLibraryStore, type LibraryProject } from '../../utils/library'
import {
  useProjectTree, reconcile, rowsOf, moveItems, canMove, addFolder, removeFolder, patchFolder, keyOf, folderKey,
  type TreeItem, type TreeRow, type TreeSpot,
} from '../../utils/projectTree'
import { outlineOfThings, type Outline } from '../../utils/projectOutline'
import { useFrameUi } from '../../utils/pieceFrames'

export interface ProjectFile { file: string; name: string; savedAt: number; size: number }

interface Props {
  /** Read the saved projects again when this changes. */
  rev: number
  /** The file being read or written now, if any. */
  busyFile: string | null
  onOpen: (p: ProjectFile) => void
  onPlace: (p: ProjectFile) => void
  onSaveOver: (p: ProjectFile) => void
  onDelete: (p: ProjectFile) => void
  /** Save the canvas as a new project; resolves to its file. */
  onSaveNew: (name: string) => Promise<string | null>
  /** The list's height: fixed, it scrolls. */
  height: number
}

const ROW_H = 46
const FOLDER_H = 30
const INDENT = 16
const ACCENT = 'rgba(120,170,255,0.95)'

const fmtSize = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`)
const fmtDate = (t: number) => {
  const d = new Date(t)
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}

// ── A project's map: its cards and tiles where they lie, drawn small ──

const maps = new WeakMap<LibraryProject, { outline: Outline; cards: number; tiles: number }>()
function mapOf(p: LibraryProject) {
  let m = maps.get(p)
  if (!m) {
    const outline = outlineOfThings(p.groups, p.boards, p.tiles ?? [], 0.1)
    // The biggest when there are a great many: they carry the picture.
    if (outline.parts.length > 160) outline.parts = [...outline.parts].sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 160)
    m = { outline, cards: p.groups.length, tiles: (p.tiles ?? []).filter(t => !t.cardRef).length }
    maps.set(p, m)
  }
  return m
}

const MAP_W = 54, MAP_H = 34
const MiniMap: React.FC<{ project: LibraryProject | undefined }> = React.memo(({ project }) => {
  const o = project ? mapOf(project).outline : null
  const k = o ? Math.min((MAP_W - 6) / Math.max(1, o.w), (MAP_H - 6) / Math.max(1, o.h)) : 0
  const ox = o ? (MAP_W - o.w * k) / 2 : 0, oy = o ? (MAP_H - o.h * k) / 2 : 0
  return (
    <div style={{
      position: 'relative', width: MAP_W, height: MAP_H, flexShrink: 0, borderRadius: 5, overflow: 'hidden',
      background: 'rgba(0,0,0,0.28)', border: '1px solid rgba(255,255,255,0.08)',
    }}>
      {o?.parts.map((p, i) => (
        <div key={i} style={{
          position: 'absolute', left: ox + (p.x - o.x) * k, top: oy + (p.y - o.y) * k,
          width: Math.max(1.5, p.w * k), height: Math.max(1.5, p.h * k),
          background: p.color, borderRadius: 1, opacity: p.kind === 'card' ? 0.95 : 0.75,
          outline: p.kind === 'tile' ? '0.5px solid rgba(255,255,255,0.35)' : undefined,
        }} />
      ))}
    </div>
  )
})

// ── Icons: each button has one, and it never changes ──

const Icon: React.FC<{ d: string; size?: number }> = ({ d, size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" style={{ pointerEvents: 'none', display: 'block' }}>
    <path d={d} />
  </svg>
)
const I = {
  chevron: 'M6 4l4 4-4 4',
  folder: 'M1.5 4.5v8h13v-6.5h-6l-1.5-1.5z',
  newFolder: 'M1.5 4.5v8h13v-6.5h-6l-1.5-1.5zM8 7.5v3.5M6.25 9.25h3.5',
  open: 'M2.5 6v-3.5h11v11h-11v-3.5M1 8h8M6.5 5.5l2.5 2.5-2.5 2.5',
  place: 'M2 4.5v-2.5h2.5M11.5 2h2.5v2.5M14 11.5v2.5h-2.5M4.5 14h-2.5v-2.5M8 5v6M5 8h6',
  saveOver: 'M8 2v7.5M5 6.5l3 3 3-3M2.5 11v2.5h11v-2.5',
  trash: 'M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.7 9h6.6l.7-9M6.6 7v4M9.4 7v4',
  close: 'M4 4l8 8M12 4l-8 8',
  search: 'M7 12a5 5 0 100-10 5 5 0 000 10zM10.8 10.8l3.2 3.2',
  frame: 'M2 5.5h12v8h-12zM2 5.5v-2h5v2',
}

const rowBtn: React.CSSProperties = {
  width: 24, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  background: 'none', border: 'none', borderRadius: 5, padding: 0, cursor: 'pointer', color: 'rgba(255,255,255,0.38)',
}
const RowButton: React.FC<{ title: string; d: string; hue?: string; onClick: () => void }> = ({ title, d, hue = ACCENT, onClick }) => (
  <button
    title={title} data-row-btn style={rowBtn}
    onPointerDown={e => e.stopPropagation()}
    onDoubleClick={e => e.stopPropagation()}
    onMouseEnter={e => { e.currentTarget.style.color = hue; e.currentTarget.style.background = 'rgba(255,255,255,0.08)' }}
    onMouseLeave={e => { e.currentTarget.style.color = 'rgba(255,255,255,0.38)'; e.currentTarget.style.background = 'none' }}
    onClick={e => { e.stopPropagation(); onClick() }}
  ><Icon d={d} /></button>
)

interface Drag { keys: string[]; x: number; y: number; spot: TreeSpot | null; line: { top: number; left: number } | null; into: string | null }

export const ProjectBrowser: React.FC<Props> = ({ rev, busyFile, onOpen, onPlace, onSaveOver, onDelete, onSaveNew, height }) => {
  const [files, setFiles] = useState<ProjectFile[] | null>(null)
  const items = useProjectTree(s => s.items)
  const loaded = useProjectTree(s => s.loaded)
  const projects = useLibraryStore(s => s.projects)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [lastPick, setLastPick] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [saveName, setSaveName] = useState('')
  const [saving, setSaving] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const showFrames = useFrameUi(s => s.show)
  const setShowFrames = useFrameUi(s => s.setShow)

  // The saved projects there are: the app's own saves, newest first.
  useEffect(() => {
    let live = true
    void useProjectTree.getState().load()
    fetch('/api/library/list').then(r => r.json()).then((list: (ProjectFile & { dir?: string })[]) => {
      if (live) setFiles(list.filter(f => !f.dir && !f.file.includes('/')).sort((a, b) => b.savedAt - a.savedAt))
    }).catch(() => { if (live) setFiles([]) })
    // Their maps come from the light copies the Card Browser also reads.
    void useLibraryStore.getState().load()
    return () => { live = false }
  }, [rev])

  // The arrangement, agreeing with what is saved. Kept once both are read.
  useEffect(() => {
    if (!files || !loaded) return
    const next = reconcile(useProjectTree.getState().items, files.map(f => f.file))
    if (next !== useProjectTree.getState().items) useProjectTree.getState().set(next)
  }, [files, loaded])

  const fileOf = useMemo(() => new Map((files ?? []).map(f => [f.file, f])), [files])
  const lightOf = useMemo(() => new Map(projects.filter(p => !p.dir).map(p => [p.file, p])), [projects])
  const q = query.trim().toLowerCase()
  const rows: TreeRow[] = useMemo(() => {
    const all = items.filter(i => i.t === 'folder' || fileOf.has(i.file))
    if (!q) return rowsOf(all)
    // Searching: the projects that match, as one plain list.
    return all.flatMap(item => item.t === 'project' && (fileOf.get(item.file)!.name.toLowerCase().includes(q)) ? [{ item, key: keyOf(item), depth: 0 }] : [])
  }, [items, fileOf, q])

  const setItems = (next: TreeItem[]) => useProjectTree.getState().set(next)

  // ── Picking ──
  function pick(key: string, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    if (e.shiftKey && lastPick) {
      const a = rows.findIndex(r => r.key === lastPick), b = rows.findIndex(r => r.key === key)
      if (a >= 0 && b >= 0) { setPicked(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(r => r.key)); return }
    }
    if (e.ctrlKey || e.metaKey) setPicked(p => (p.includes(key) ? p.filter(k => k !== key) : [...p, key]))
    else setPicked([key])
    setLastPick(key)
  }

  // ── Dragging rows: to reorder, or into a folder ──
  function spotAt(x: number, y: number, keys: string[]): Pick<Drag, 'spot' | 'line' | 'into'> {
    const list = listRef.current
    if (!list) return { spot: null, line: null, into: null }
    const box = list.getBoundingClientRect()
    if (x < box.left || x > box.right || y < box.top - 20 || y > box.bottom + 20) return { spot: null, line: null, into: null }
    const els = [...list.querySelectorAll<HTMLElement>('[data-row]')]
    const el = els.find(n => { const r = n.getBoundingClientRect(); return y >= r.top && y < r.bottom })
    const yIn = (top: number) => top - box.top + list.scrollTop
    if (!el) {
      // Below the last row: the end of the list.
      const last = els[els.length - 1]?.getBoundingClientRect()
      const spot = { parent: null, before: null }
      return canMove(items, keys, spot) ? { spot, line: { top: last ? yIn(last.bottom) : 0, left: 8 }, into: null } : { spot: null, line: null, into: null }
    }
    const row = rows.find(r => r.key === el.dataset.row)
    if (!row) return { spot: null, line: null, into: null }
    const r = el.getBoundingClientRect()
    const f = (y - r.top) / r.height
    const left = 8 + row.depth * INDENT
    const sibs = items.filter(i => i.parent === row.item.parent)
    const after = () => { const n = sibs.findIndex(i => keyOf(i) === row.key); return sibs[n + 1] ? keyOf(sibs[n + 1]) : null }
    let spot: TreeSpot, line: Drag['line'] = null, into: string | null = null
    if (row.item.t === 'folder' && f > 0.28 && (f < 0.72 || row.item.open)) {
      spot = { parent: row.item.id, before: null }; into = row.key
    } else if (f < 0.5) {
      spot = { parent: row.item.parent, before: row.key }; line = { top: yIn(r.top), left }
    } else {
      spot = { parent: row.item.parent, before: after() }; line = { top: yIn(r.bottom), left }
    }
    return canMove(items, keys, spot) ? { spot, line, into } : { spot: null, line: null, into: null }
  }

  function startDrag(key: string, e: React.PointerEvent) {
    if (e.button !== 0 || q || renaming) return
    const x0 = e.clientX, y0 = e.clientY
    let keys: string[] | null = null
    const move = (ev: PointerEvent) => {
      if (!keys) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return
        // What is picked goes together, in its listed order; a row that is
        // not among the picked goes alone.
        const set = picked.includes(key) ? new Set(picked) : new Set([key])
        keys = rows.filter(r => set.has(r.key)).map(r => r.key)
        if (!picked.includes(key)) { setPicked([key]); setLastPick(key) }
      }
      const list = listRef.current
      if (list) {
        // Near the top or bottom edge, the list rolls on.
        const b = list.getBoundingClientRect()
        if (ev.clientY < b.top + 24) list.scrollTop -= 12
        else if (ev.clientY > b.bottom - 24) list.scrollTop += 12
      }
      setDrag({ keys, x: ev.clientX, y: ev.clientY, ...spotAt(ev.clientX, ev.clientY, keys) })
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      if (keys) {
        const { spot } = spotAt(ev.clientX, ev.clientY, keys)
        if (spot) {
          let next = moveItems(useProjectTree.getState().items, keys, spot)
          // A folder dropped into shows what it was given.
          if (spot.parent) next = patchFolder(next, spot.parent, { open: true })
          setItems(next)
        }
      }
      setDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // ── Folders ──
  function newFolder() {
    // Round what is picked, where the first of it lies; else at the top.
    const keys = rows.filter(r => picked.includes(r.key)).map(r => r.key)
    const first = keys.length ? items.find(i => keyOf(i) === keys[0]) : undefined
    const made = addFolder(items, 'New folder', first ? { parent: first.parent, before: keyOf(first) } : { parent: null, before: null }, keys)
    setItems(made.items)
    setPicked([folderKey(made.id)]); setLastPick(folderKey(made.id))
    setRenaming(made.id)
    if (!first && listRef.current) listRef.current.scrollTop = 0
  }

  async function saveNew() {
    const name = saveName.trim()
    if (!name || saving) return
    setSaving(true)
    try {
      const file = await onSaveNew(name)
      if (file) {
        setSaveName('')
        // Into the folder that is picked, if one is.
        const into = picked.length === 1 ? items.find(i => i.t === 'folder' && keyOf(i) === picked[0]) : undefined
        if (into && into.t === 'folder') {
          const cur = useProjectTree.getState().items
          const have = cur.some(i => i.t === 'project' && i.file === file) ? cur : [{ t: 'project' as const, file, parent: null }, ...cur]
          setItems(patchFolder(moveItems(have, [`p:${file}`], { parent: into.id, before: null }), into.id, { open: true }))
        }
      }
    } finally { setSaving(false) }
  }

  const dragging = drag ? new Set(drag.keys) : null
  const nothing = files !== null && files.length === 0

  return (
    <div data-project-browser style={{ display: 'flex', flexDirection: 'column', userSelect: 'none' }}>
      {/* ── Head: what this is, find, new folder ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px 8px' }}>
        <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.38)', letterSpacing: '0.6px', textTransform: 'uppercase', flexShrink: 0 }}>Projects</div>
        <div style={{
          flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, height: 26, padding: '0 8px', borderRadius: 6,
          background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.10)', color: 'rgba(255,255,255,0.4)',
        }}>
          <Icon d={I.search} size={12} />
          <input
            value={query} onChange={e => setQuery(e.target.value)} placeholder="Find a project"
            onKeyDown={e => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }}
            style={{ flex: 1, minWidth: 0, background: 'none', border: 'none', outline: 'none', color: '#fff', fontSize: 11, fontFamily: 'inherit' }}
          />
        </div>
        <button
          title="New folder. With rows picked, it holds them"
          onClick={newFolder}
          style={{
            display: 'flex', alignItems: 'center', gap: 6, height: 26, padding: '0 10px', borderRadius: 6, cursor: 'pointer', flexShrink: 0,
            background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.10)', color: 'rgba(255,255,255,0.75)',
            fontSize: 11, fontWeight: 600, fontFamily: 'inherit',
          }}
          onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.12)')}
          onMouseLeave={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.06)')}
        ><Icon d={I.newFolder} />New folder</button>
        <button
          title="Show the frames round projects set down on the canvas"
          data-frames-toggle
          onClick={() => setShowFrames(!showFrames)}
          style={{
            display: 'flex', alignItems: 'center', gap: 6, height: 26, padding: '0 10px', borderRadius: 6, cursor: 'pointer', flexShrink: 0,
            background: showFrames ? 'rgba(120,170,255,0.28)' : 'rgba(255,255,255,0.06)',
            border: `1px solid ${showFrames ? 'rgba(120,170,255,0.7)' : 'rgba(255,255,255,0.10)'}`,
            color: showFrames ? '#fff' : 'rgba(255,255,255,0.55)', fontSize: 11, fontWeight: 600, fontFamily: 'inherit',
          }}
        ><Icon d={I.frame} />Frames</button>
      </div>

      {/* ── The list ── */}
      <div
        ref={listRef} data-project-list
        onPointerDown={e => { if (e.target === e.currentTarget) setPicked([]) }}
        style={{
          position: 'relative', height, overflowY: 'auto', overflowX: 'hidden', margin: '0 4px', borderRadius: 6,
          background: 'rgba(0,0,0,0.18)', border: '1px solid rgba(255,255,255,0.06)',
        }}
      >
        {rows.map(row => {
          const { item, key, depth } = row
          const on = picked.includes(key)
          const faded = dragging?.has(key)
          const base: React.CSSProperties = {
            display: 'flex', alignItems: 'center', gap: 8, boxSizing: 'border-box',
            paddingLeft: 8 + depth * INDENT, paddingRight: 6, cursor: 'default', opacity: faded ? 0.35 : 1,
            background: drag?.into === key ? 'rgba(120,170,255,0.22)' : on ? 'rgba(120,170,255,0.14)' : 'transparent',
            boxShadow: drag?.into === key ? `inset 0 0 0 1px ${ACCENT}` : on ? 'inset 2px 0 0 rgba(120,170,255,0.9)' : 'none',
          }
          if (item.t === 'folder') {
            return (
              <div
                key={key} data-row={key} data-folder-row
                style={{ ...base, height: FOLDER_H }}
                onPointerDown={e => { if ((e.target as Element).closest('[data-row-btn],input')) return; pick(key, e); startDrag(key, e) }}
                onDoubleClick={() => setRenaming(item.id)}
              >
                <button
                  data-row-btn title={item.open ? 'Close folder' : 'Open folder'}
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => { e.stopPropagation(); setItems(patchFolder(items, item.id, { open: !item.open })) }}
                  onDoubleClick={e => e.stopPropagation()}
                  style={{ ...rowBtn, width: 18, height: 18, color: 'rgba(255,255,255,0.5)', transform: item.open ? 'rotate(90deg)' : 'none' }}
                ><Icon d={I.chevron} size={12} /></button>
                <span style={{ color: 'rgba(235,200,120,0.9)', flexShrink: 0 }}><Icon d={I.folder} /></span>
                {renaming === item.id ? (
                  <input
                    autoFocus defaultValue={item.name}
                    onFocus={e => e.currentTarget.select()}
                    onPointerDown={e => e.stopPropagation()}
                    onBlur={e => { setItems(patchFolder(items, item.id, { name: e.currentTarget.value.trim() || item.name })); setRenaming(null) }}
                    onKeyDown={e => {
                      e.stopPropagation()
                      if (e.key === 'Enter') e.currentTarget.blur()
                      if (e.key === 'Escape') { e.currentTarget.value = item.name; e.currentTarget.blur() }
                    }}
                    style={{
                      flex: 1, minWidth: 0, height: 20, boxSizing: 'border-box', background: 'rgba(0,0,0,0.35)', border: `1px solid ${ACCENT}`,
                      borderRadius: 4, outline: 'none', color: '#fff', fontSize: 11.5, fontWeight: 600, fontFamily: 'inherit', padding: '0 5px', margin: '0 -6px',
                    }}
                  />
                ) : (
                  <span style={{ flex: 1, minWidth: 0, fontSize: 11.5, fontWeight: 600, color: 'rgba(255,255,255,0.88)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</span>
                )}
                <span style={{ fontSize: 10, color: 'rgba(255,255,255,0.3)', flexShrink: 0, minWidth: 14, textAlign: 'right' }}>{row.count}</span>
                <RowButton title="Remove this folder (what is in it stays)" d={I.close} hue="rgba(255,120,110,0.95)" onClick={() => { setItems(removeFolder(items, item.id)); setPicked(p => p.filter(k => k !== key)) }} />
              </div>
            )
          }
          const f = fileOf.get(item.file)!
          const light = lightOf.get(item.file)
          const m = light ? mapOf(light) : null
          const busy = busyFile === item.file
          return (
            <div
              key={key} data-row={key} data-project-row={f.name}
              style={{ ...base, height: ROW_H }}
              onPointerDown={e => { if ((e.target as Element).closest('[data-row-btn]')) return; pick(key, e); startDrag(key, e) }}
              onDoubleClick={() => onOpen(f)}
              onMouseEnter={e => { if (!on && !drag) e.currentTarget.style.background = 'rgba(255,255,255,0.05)' }}
              onMouseLeave={e => { if (!on && !drag) e.currentTarget.style.background = 'transparent' }}
            >
              <MiniMap project={light} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: busy ? ACCENT : 'rgba(255,255,255,0.9)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {f.name}
                </div>
                <div style={{ fontSize: 9.5, color: 'rgba(255,255,255,0.36)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {busy ? 'Reading…' : `${m ? `${m.cards} card${m.cards === 1 ? '' : 's'}${m.tiles ? `, ${m.tiles} tile${m.tiles === 1 ? '' : 's'}` : ''}  ·  ` : ''}${fmtDate(f.savedAt)}  ·  ${fmtSize(f.size)}`}
                </div>
              </div>
              <RowButton title="Place on the canvas: an outline follows the mouse, click to set it down" d={I.place} onClick={() => onPlace(f)} />
              <RowButton title="Open: replaces the canvas with this project" d={I.open} onClick={() => onOpen(f)} />
              <RowButton title="Save the canvas over this project" d={I.saveOver} hue="rgba(120,210,140,0.95)" onClick={() => onSaveOver(f)} />
              <RowButton title="Delete this saved project" d={I.trash} hue="rgba(255,120,110,0.95)" onClick={() => onDelete(f)} />
            </div>
          )
        })}
        {rows.length === 0 && (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: 'rgba(255,255,255,0.3)', pointerEvents: 'none' }}>
            {files === null ? 'Reading the saved projects…' : q ? 'No project of that name' : nothing ? 'Nothing saved yet' : ''}
          </div>
        )}
        {/* Where a dragged row would go: a line over the list, nothing moves. */}
        {drag?.line && (
          <div style={{ position: 'absolute', left: drag.line.left, right: 6, top: drag.line.top - 1, height: 2, borderRadius: 1, background: ACCENT, boxShadow: '0 0 6px rgba(120,170,255,0.8)', pointerEvents: 'none' }} />
        )}
      </div>

      {/* What is being dragged, on the mouse. */}
      {drag && (
        <div style={{
          position: 'fixed', left: drag.x + 12, top: drag.y + 10, zIndex: 2100, pointerEvents: 'none',
          background: 'rgba(40,70,120,0.96)', border: `1px solid ${ACCENT}`, borderRadius: 6, padding: '4px 9px',
          fontSize: 11, fontWeight: 600, color: '#fff', boxShadow: '0 6px 18px rgba(0,0,0,0.5)', whiteSpace: 'nowrap',
        }}>
          {drag.keys.length === 1
            ? (() => { const it = items.find(i => keyOf(i) === drag.keys[0]); return it?.t === 'folder' ? it.name : it ? fileOf.get(it.file)?.name : '' })()
            : `${drag.keys.length} things`}
        </div>
      )}

      {/* ── Save the canvas as a new project ── */}
      <div style={{ display: 'flex', gap: 6, padding: '8px 8px 6px' }}>
        <input
          value={saveName} onChange={e => setSaveName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') void saveNew() }}
          placeholder="Save the canvas as a new project: its name"
          style={{
            flex: 1, minWidth: 0, height: 28, boxSizing: 'border-box', background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.15)',
            borderRadius: 6, outline: 'none', color: '#fff', fontSize: 11, padding: '0 9px', fontFamily: 'inherit',
          }}
        />
        <button
          onClick={() => void saveNew()}
          style={{
            height: 28, background: 'rgba(100,200,120,0.25)', border: '1px solid rgba(100,200,120,0.4)', borderRadius: 6,
            color: 'rgba(255,255,255,0.9)', fontSize: 11, fontWeight: 600, padding: '0 14px', cursor: 'pointer', fontFamily: 'inherit',
            opacity: saveName.trim() && !saving ? 1 : 0.5,
          }}
        >Save</button>
      </div>
    </div>
  )
}
