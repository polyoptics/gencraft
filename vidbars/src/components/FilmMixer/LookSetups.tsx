import React, { useEffect, useRef, useState } from 'react'
import type { ProjectGroup } from '../../store/boardsStore'
import { useFreeNodeStore } from '../../store/freeNodeStore'
import type { DockedClip } from '../../utils/filmShots'
import { deleteSetup, duplicateSetup, lookFor, mainSetup, openSetup, renameSetup, saveAsSetup, shotChanged, type MixShots } from '../../utils/lookMix'

/** The mixer's setups: the look of every shot of the film, under a name (the film look mixer's own). The one in
 *  use is what the mixer shows, kept as it changes; opening another swaps every shot to it. Looks are shared: a
 *  look changed in one setup is changed in every setup that wears it. */
export function LookSetups({ nodeId, clips, styles, colourOf, total, lenOf, btn, C }: {
  nodeId: string; clips: DockedClip[]; styles: ProjectGroup[]; colourOf: (g: ProjectGroup | null) => string
  total: number; lenOf: (c: DockedClip) => number; btn: React.CSSProperties; C: Record<string, string>
}) {
  const mix = useFreeNodeStore(s => s.nodes[nodeId]?.lookMix)
  const [open, setOpen] = useState(false)
  /** A name being typed: for a new setup, a copy, or a new name. */
  const [ask, setAsk] = useState<{ what: 'new' | 'copy' | 'rename'; of: string; text: string; error?: string } | null>(null)
  const [sure, setSure] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  const current = mainSetup(mix)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('pointerdown', away, true)
    return () => window.removeEventListener('pointerdown', away, true)
  }, [open])
  const all: { name: string; shots: MixShots; at?: number }[] = [
    { name: current, shots: mix?.shots ?? {} },
    ...Object.entries(mix?.setups ?? {}).map(([name, s]) => ({ name, shots: s.shots, at: s.at })),
  ].sort((a, b) => a.name.localeCompare(b.name))
  const go = () => {
    if (!ask) return
    const error = ask.what === 'new' ? saveAsSetup(nodeId, ask.text) : ask.what === 'copy' ? duplicateSetup(nodeId, ask.of, ask.text) : renameSetup(nodeId, ask.of, ask.text)
    if (error) setAsk({ ...ask, error })
    else { setAsk(null); if (ask.what === 'new') setOpen(false) }
  }
  const small: React.CSSProperties = { ...btn, height: 22, padding: '0 7px', fontSize: 12 }
  const free = (base: string) => { const taken = new Set(all.map(s => s.name)); let n = 2; while (taken.has(`${base} ${n}`)) n++; return `${base} ${n}` }
  const summary = (shots: MixShots) => {
    const n = new Map<string, number>()
    let own = 0
    for (const c of clips) { const g = lookFor(shots, styles, c.key); if (g) n.set(g.name, (n.get(g.name) ?? 0) + 1); if (shotChanged(shots, styles, c.key)) own++ }
    return [...[...n].sort((a, b) => b[1] - a[1]).map(([name, k]) => `${name} ${k}`), ...(own ? [`own settings ${own}`] : [])].join(' · ')
  }
  const nameBox = ask && (
    <form data-look-mixer-setup-name onSubmit={e => { e.preventDefault(); go() }} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '8px 12px', flexWrap: 'wrap' }}>
      <span style={{ color: C.dim }}>{ask.what === 'new' ? 'Save as' : ask.what === 'copy' ? `Copy of ${ask.of}` : `Rename ${ask.of}`}</span>
      <input autoFocus value={ask.text} onFocus={e => e.target.select()} onChange={e => setAsk({ ...ask, text: e.target.value, error: undefined })}
        onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setAsk(null) }}
        style={{ flex: 1, minWidth: 140, height: 24, background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 4, padding: '0 6px', fontFamily: 'inherit', fontSize: 13 }} />
      <button type="submit" style={small}>OK</button>
      <button type="button" style={small} onClick={() => setAsk(null)}>Cancel</button>
      {ask.error && <span style={{ color: C.warn, width: '100%' }}>{ask.error}</span>}
    </form>
  )
  return (
    <div ref={ref} style={{ position: 'relative', marginLeft: 8 }}>
      <button data-look-mixer-setup={current} style={{ ...btn, borderRadius: 13, background: '#1b2730', border: '1px solid #3d5a70', maxWidth: 260 }} onClick={() => { setAsk(null); setSure(''); setOpen(o => !o) }}
        title="The setup: the look of every shot, under a name, saved as you go. Click to open another one, keep this one and go on in a new one, duplicate, rename or delete">
        <span style={{ color: C.dim }}>setup</span> <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{current}</b> <span style={{ color: C.dim, fontSize: 10 }}>▾</span>
      </button>
      {open && (
        <div data-look-mixer-setups style={{ position: 'absolute', top: 30, left: 0, width: 560, maxHeight: 620, overflowY: 'auto', zIndex: 60, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 6, boxShadow: '0 10px 30px rgba(0,0,0,.6)', fontSize: 12 }}>
          {all.map(s => (
            <div key={s.name} data-look-mixer-setup-row={s.name} onClick={() => { if (s.name !== current) { openSetup(nodeId, s.name); setOpen(false) } }}
              style={{ padding: '8px 12px', borderBottom: `1px solid ${C.line}`, cursor: s.name === current ? 'default' : 'pointer', background: s.name === current ? C.panel2 : 'transparent' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <b style={{ flex: 1, fontSize: 13 }}>{s.name}{s.name === current && <span style={{ color: C.sel, fontWeight: 400, marginLeft: 8 }}>in use</span>}</b>
                <button style={small} onClick={e => { e.stopPropagation(); setAsk({ what: 'copy', of: s.name, text: free(s.name) }) }}>Duplicate</button>
                <button style={small} onClick={e => { e.stopPropagation(); setAsk({ what: 'rename', of: s.name, text: s.name }) }}>Rename</button>
                <button style={{ ...small, opacity: s.name === current ? 0.4 : 1, ...(sure === s.name ? { color: C.warn } : {}) }} disabled={s.name === current}
                  title={s.name === current ? 'The setup in use cannot be deleted: open another one first' : 'Undo brings it back'}
                  onClick={e => { e.stopPropagation(); if (sure !== s.name) { setSure(s.name); return } deleteSetup(nodeId, s.name); setSure('') }}>{sure === s.name ? 'Delete it?' : 'Delete'}</button>
              </div>
              <div style={{ display: 'flex', height: 8, borderRadius: 2, overflow: 'hidden', margin: '6px 0 4px' }}>
                {clips.map(c => <i key={c.key} style={{ width: `${(lenOf(c) / total) * 100}%`, background: colourOf(lookFor(s.shots, styles, c.key)), boxShadow: shotChanged(s.shots, styles, c.key) ? `inset 0 -3px 0 ${C.sel}` : 'none', borderRight: `1px solid ${C.bg}`, boxSizing: 'border-box' }} />)}
              </div>
              <div style={{ color: C.dim }}>{summary(s.shots)}{s.at ? ` · saved ${new Date(s.at).toLocaleString()}` : ''}</div>
              {ask && ask.what !== 'new' && ask.of === s.name && <div onClick={e => e.stopPropagation()}>{nameBox}</div>}
            </div>
          ))}
          {ask?.what === 'new' ? nameBox : (
            <div style={{ padding: '8px 12px' }}>
              <button data-look-mixer-setup-new style={btn} title={`Every shot's look as it is now, under a new name. You go on in the new one, and ${current} keeps what it has now`}
                onClick={() => setAsk({ what: 'new', of: current, text: free(current) })}>Save as a new setup…</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
