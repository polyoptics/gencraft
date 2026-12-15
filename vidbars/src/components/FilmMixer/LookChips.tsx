import React, { useEffect, useRef, useState } from 'react'
import { useBoardsStore, type ProjectGroup } from '../../store/boardsStore'
import { useFreeNodeStore } from '../../store/freeNodeStore'
import { useUndoCoordinator } from '../../store/undoCoordinator'
import { colourLook, moveLook, pinLook } from '../../utils/lookMix'

/** The looks, as chips: click to give one to the shot, drag one onto a shot, drag along the row to put it in
 *  another place. A right click: who wears it, its name, its colour, and the ones not in use out of the way under
 *  "more looks". Only how the mixer shows them: a Style card itself changes by Rename alone. */
export function LookChips({ nodeId, styles, currentId, selectedCount, shotCount, usedBy, colourOf, palette, onGive, onGiveAll, onSelect, dragType, btn, C }: {
  nodeId: string; styles: ProjectGroup[]; currentId?: string; selectedCount: number; shotCount: number
  usedBy: (id: string) => number; colourOf: (g: ProjectGroup | null) => string; palette: string[]
  onGive: (id: string) => void; onGiveAll: (id: string) => void; onSelect: (id: string) => void
  dragType: string; btn: React.CSSProperties; C: Record<string, string>
}) {
  const row = useFreeNodeStore(s => s.nodes[nodeId]?.lookMix?.looks)
  const [more, setMore] = useState(false)
  const [menu, setMenu] = useState<{ id: string; name?: string } | null>(null)
  const [over, setOver] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu && !more) return
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) { setMenu(null); setMore(false) } }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [menu, more])
  const place = (g: ProjectGroup) => { const k = row?.order?.indexOf(g.id) ?? -1; return k < 0 ? 1000 + styles.indexOf(g) : k }
  const all = [...styles].sort((a, b) => place(a) - place(b))
  const away = new Set(row?.away ?? [])
  // (The look of the shot on show is always in the row.)
  const front = all.filter(g => !away.has(g.id) || g.id === currentId), rest = all.filter(g => !front.includes(g))
  const ids = all.map(g => g.id)
  const of = menu ? styles.find(g => g.id === menu.id) : undefined
  const rename = () => {
    const name = menu?.name?.trim()
    if (of && name && name !== of.name) { useUndoCoordinator.getState().checkpoint(); useBoardsStore.getState().renameGroup(of.id, name) }
    setMenu(null)
  }
  const chip = (g: ProjectGroup) => (
    <button key={g.id} data-look-mixer-look={g.name}
      title={`Give this look to ${selectedCount === 1 ? 'this shot' : `the ${selectedCount} selected shots`}. Drag it onto any shot, or along the row to move it. Right-click for more`}
      draggable onDragStart={e => { e.stopPropagation(); e.dataTransfer.setData(dragType, g.id); e.dataTransfer.effectAllowed = 'copyMove' }}
      onDragOver={e => { if (e.dataTransfer.types.includes(dragType)) { e.preventDefault(); e.stopPropagation(); if (over !== g.id) setOver(g.id) } }}
      onDragLeave={() => setOver('')} onDragEnd={() => setOver('')}
      onDrop={e => { const id = e.dataTransfer.getData(dragType); setOver(''); if (!id) return; e.preventDefault(); e.stopPropagation(); if (id !== g.id) moveLook(nodeId, ids, id, g.id) }}
      onClick={() => onGive(g.id)}
      onContextMenu={e => { e.preventDefault(); e.stopPropagation(); setMenu({ id: g.id }) }}
      style={{ ...btn, fontWeight: 600, border: `1px solid ${currentId === g.id ? '#fff' : C.line}`, ...(over === g.id ? { boxShadow: `inset 3px 0 0 ${C.sel}` } : {}) }}>
      <i style={{ width: 10, height: 10, borderRadius: 2, background: colourOf(g), display: 'inline-block' }} />
      {g.name}<span style={{ color: C.dim, fontWeight: 400 }}>{usedBy(g.id)}</span>
    </button>
  )
  const item = (label: string, go: () => void, off = false) => (
    <button key={label} disabled={off} data-look-mixer-look-item={label} onClick={e => { e.stopPropagation(); go() }}
      style={{ ...btn, width: '100%', background: 'transparent', border: 'none', justifyContent: 'flex-start', opacity: off ? 0.4 : 1 }}>{label}</button>
  )
  const n = of ? usedBy(of.id) : 0
  return (
    <div ref={ref} style={{ display: 'contents' }}>
      {front.map(chip)}
      {rest.length > 0 && <button data-look-mixer-more-looks style={{ ...btn, color: C.dim }} onClick={() => setMore(v => !v)} title="The looks put out of the way">more looks ({rest.length}) {more ? '▴' : '▾'}</button>}
      {more && rest.map(chip)}
      {menu && of && (
        <div style={{ position: 'relative', width: 0, height: 0, alignSelf: 'flex-end' }}>
          <div data-look-mixer-look-menu onPointerDown={e => e.stopPropagation()} style={{ position: 'absolute', right: 0, top: 4, width: 250, zIndex: 60, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 6, boxShadow: '0 10px 30px #000a', padding: 4 }}>
            {menu.name === undefined ? <>
              <div style={{ padding: '4px 10px', color: C.dim, borderBottom: `1px solid ${C.line}`, marginBottom: 4 }}>{of.name}</div>
              {item(selectedCount === 1 ? 'Give it to this shot' : `Give it to the ${selectedCount} selected shots`, () => { onGive(of.id); setMenu(null) })}
              {item(`Give it to all ${shotCount} shots`, () => { onGiveAll(of.id); setMenu(null) })}
              {item(`Select the ${n === 1 ? 'shot' : `${n} shots`} wearing it`, () => { onSelect(of.id); setMenu(null) }, !n)}
              {item('Rename…', () => setMenu({ ...menu, name: of.name }))}
              {item(away.has(of.id) ? 'Pin it up front' : 'Put it under more looks', () => { pinLook(nodeId, of.id, away.has(of.id)); setMenu(null) })}
              <div style={{ display: 'flex', gap: 5, padding: '6px 10px' }}>
                {palette.map(c => {
                  const has = styles.find(g => g.id !== of.id && colourOf(g) === c)
                  return <button key={c} data-look-mixer-look-colour={c} title={colourOf(of) === c ? 'Its colour now' : has ? `Swap colours with ${has.name}` : 'Give it this colour'}
                    onClick={e => { e.stopPropagation(); colourLook(nodeId, { [of.id]: c, ...(has ? { [has.id]: colourOf(of) } : {}) }); setMenu(null) }}
                    style={{ width: 20, height: 20, padding: 0, borderRadius: 4, cursor: 'pointer', background: c, opacity: has ? 0.45 : 1, border: `2px solid ${colourOf(of) === c ? '#fff' : 'transparent'}` }} />
                })}
              </div>
            </> : (
              <form data-look-mixer-look-name onSubmit={e => { e.preventDefault(); rename() }} style={{ display: 'flex', gap: 6, padding: 6 }}>
                <input autoFocus value={menu.name} onFocus={e => e.target.select()} onChange={e => setMenu({ ...menu, name: e.target.value })}
                  onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setMenu(null) }}
                  style={{ flex: 1, minWidth: 0, height: 24, background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 4, padding: '0 6px', fontFamily: 'inherit', fontSize: 13 }} />
                <button type="submit" style={btn}>OK</button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
