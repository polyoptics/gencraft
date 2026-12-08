// FrameLayer — the frames round pieces of work (utils/pieceFrames), drawn in
// the canvas's tilt stage in flat screen px (canvas x zoom + pan), as the
// placing outline is. A frame's box takes no clicks: what is in it is worked
// on as ever. Its name tab moves the frame and all in it, its corner
// reshapes the frame alone, and the tab's two buttons save what is in it
// back to its project, or take the frame away.
//
// The tab and corner are a constant screen size at every zoom.

import React, { useState } from 'react'
import { useCanvasStore } from '../../store/canvasStore'
import { useFreeNodeStore, type PieceFrame } from '../../store/freeNodeStore'
import { useUndoCoordinator } from '../../store/undoCoordinator'
import { useExportProjectStore } from '../../store/exportProjectStore'
import { canvasPointUnder } from '../../utils/placeTool'
import { useFrameUi, frameHolds, beginFrameMove, applyFrameMove, FRAME_MIN } from '../../utils/pieceFrames'

const LINE = 'rgba(160,200,255,0.55)'
const TAB_H = 24

const TabButton: React.FC<{ title: string; d: string; hue: string; name: string; onClick: () => void }> = ({ title, d, hue, name, onClick }) => (
  <button
    title={title} data-frame-btn={name}
    onPointerDown={e => e.stopPropagation()}
    onDoubleClick={e => e.stopPropagation()}
    onClick={e => { e.stopPropagation(); onClick() }}
    onMouseEnter={e => { e.currentTarget.style.color = hue; e.currentTarget.style.background = 'rgba(255,255,255,0.12)' }}
    onMouseLeave={e => { e.currentTarget.style.color = 'rgba(255,255,255,0.6)'; e.currentTarget.style.background = 'none' }}
    style={{
      width: 20, height: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, padding: 0,
      background: 'none', border: 'none', borderRadius: 4, cursor: 'pointer', color: 'rgba(255,255,255,0.6)',
    }}
  >
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ pointerEvents: 'none' }}><path d={d} /></svg>
  </button>
)

const Frame: React.FC<{ f: PieceFrame; pan: { x: number; y: number }; zoom: number }> = ({ f, pan, zoom }) => {
  const [renaming, setRenaming] = useState(false)
  const [held, setHeld] = useState(false)
  const setFrame = useFreeNodeStore(s => s.setFrame)

  /** A drag from a press at `e`: `to` hears how far the mouse has gone, in
   *  canvas units, read through the tilt as every drag is. */
  const dragFrom = (e: React.PointerEvent, to: (dx: number, dy: number) => void) => {
    if (e.button !== 0) return
    e.stopPropagation(); e.preventDefault()
    const from = canvasPointUnder(e.clientX, e.clientY)
    if (!from) return
    let began = false
    const move = (ev: PointerEvent) => {
      const at = canvasPointUnder(ev.clientX, ev.clientY)
      if (!at) return
      if (!began) {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return
        began = true
        useUndoCoordinator.getState().checkpoint()
        setHeld(true)
      }
      to(at.cx - from.cx, at.cy - from.cy)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setHeld(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const saveBack = () => {
    if (!f.project) return
    useExportProjectStore.getState().openExport(frameHolds(f), f.project)
  }

  return (
    <div data-frame={f.id} data-frame-name={f.name} style={{
      position: 'absolute', left: pan.x + f.x * zoom, top: pan.y + f.y * zoom, width: f.w * zoom, height: f.h * zoom,
      boxSizing: 'border-box', border: `1.5px solid ${held ? 'rgba(160,200,255,0.95)' : LINE}`, borderRadius: 12,
      background: 'rgba(120,170,255,0.035)', pointerEvents: 'none',
    }}>
      {/* The name tab, on the frame's top edge. */}
      <div
        data-frame-tab
        title="Drag to move the frame and everything in it"
        onPointerDown={e => {
          if (renaming) return
          let m: ReturnType<typeof beginFrameMove> | null = null
          dragFrom(e, (dx, dy) => { m ??= beginFrameMove(useFreeNodeStore.getState().frames[f.id] ?? f); applyFrameMove(m, dx, dy) })
        }}
        onDoubleClick={() => setRenaming(true)}
        style={{
          position: 'absolute', left: 10, bottom: '100%', marginBottom: -1, height: TAB_H, maxWidth: 'max(220px, calc(100% - 20px))',
          display: 'flex', alignItems: 'center', gap: 4, padding: '0 4px 0 10px', boxSizing: 'border-box',
          background: 'rgba(34,48,82,0.96)', borderStyle: 'solid', borderWidth: '1.5px 1.5px 0 1.5px', borderColor: held ? 'rgba(160,200,255,0.95)' : LINE,
          borderRadius: '8px 8px 0 0', color: '#fff', font: '600 12px system-ui, sans-serif', textShadow: '0 1px 2px rgba(0,0,0,0.6)',
          pointerEvents: 'auto', cursor: held ? 'grabbing' : 'grab', userSelect: 'none', whiteSpace: 'nowrap',
        }}
      >
        {renaming ? (
          <input
            autoFocus defaultValue={f.name}
            onFocus={e => e.currentTarget.select()}
            onPointerDown={e => e.stopPropagation()}
            onBlur={e => { setFrame(f.id, { name: e.currentTarget.value.trim() || f.name }); setRenaming(false) }}
            onKeyDown={e => {
              e.stopPropagation()
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') { e.currentTarget.value = f.name; e.currentTarget.blur() }
            }}
            onKeyUp={e => e.stopPropagation()}
            style={{ width: 140, height: 18, background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(160,200,255,0.8)', borderRadius: 3, outline: 'none', color: '#fff', font: 'inherit', padding: '0 4px' }}
          />
        ) : (
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{f.name}</span>
        )}
        <span style={{ width: 4, flexShrink: 0 }} />
        {f.project && (
          <TabButton
            name="save-back" hue="rgba(130,220,150,1)" d="M8 2v7.5M5 6.5l3 3 3-3M2.5 11v2.5h11v-2.5"
            title={`Save back: what is in this frame, over the saved project "${f.project.name}"`}
            onClick={saveBack}
          />
        )}
        <TabButton
          name="remove" hue="rgba(255,130,120,1)" d="M4 4l8 8M12 4l-8 8"
          title="Take the frame away (everything in it stays)"
          onClick={() => { useUndoCoordinator.getState().checkpoint(); setFrame(f.id, null) }}
        />
      </div>
      {/* The corner: reshapes the frame alone. */}
      <div
        data-frame-corner
        title="Drag to reshape the frame"
        onPointerDown={e => {
          const w0 = f.w, h0 = f.h
          dragFrom(e, (dx, dy) => setFrame(f.id, { w: Math.max(FRAME_MIN, w0 + dx), h: Math.max(FRAME_MIN, h0 + dy) }))
        }}
        style={{
          position: 'absolute', right: -1.5, bottom: -1.5, width: 16, height: 16, pointerEvents: 'auto', cursor: 'nwse-resize',
          borderRight: '3px solid rgba(160,200,255,0.9)', borderBottom: '3px solid rgba(160,200,255,0.9)', borderRadius: '0 0 12px 0', boxSizing: 'border-box',
        }}
      />
    </div>
  )
}

export const FrameLayer: React.FC = () => {
  const frames = useFreeNodeStore(s => s.frames)
  const show = useFrameUi(s => s.show)
  const pan = useCanvasStore(s => s.pan)
  const zoom = useCanvasStore(s => s.zoom)
  const list = Object.values(frames ?? {})
  if (!show || list.length === 0) return null
  return <>{list.map(f => <Frame key={f.id} f={f} pan={pan} zoom={zoom} />)}</>
}
