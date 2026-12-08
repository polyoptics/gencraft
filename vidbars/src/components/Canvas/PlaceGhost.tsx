// The outline of what a toolbar button is about to place (utils/placeTool),
// on the mouse. Drawn in the canvas's tilt stage, over the cards' overlay,
// in flat screen px (canvas x zoom + pan, as the overlay draws): flat it is
// where the cursor is, tilted it lies on the ground under the cursor. Its
// line is a constant screen width at every zoom.

import React from 'react'
import { useCanvasStore } from '../../store/canvasStore'
import { usePlacing, placeBox, placesPoint } from '../../utils/placeTool'
import { outlineOf, canvasRects, rectsOverlap } from '../../utils/projectOutline'

const LINE = 'rgba(150,200,255,0.95)'
const OVER = 'rgba(255,110,100,0.95)'

export const PlaceGhost: React.FC = () => {
  const kind = usePlacing(s => s.kind)
  const at = usePlacing(s => s.at)
  const free = usePlacing(s => s.free)
  // An effect over a loop strip: the strip marks where it goes in.
  const onRail = usePlacing(s => !!s.rail)
  const pan = useCanvasStore(s => s.pan)
  const zoom = useCanvasStore(s => s.zoom)
  const project = usePlacing(s => s.project)
  if (!kind || !at || onRail) return null
  const b = placeBox(kind, at, zoom, free)
  const left = b.left * zoom + pan.x, top = b.top * zoom + pan.y
  if (kind === 'project' && project) {
    // The whole project: the box round it, and each card and tile in it
    // where it will lie. What would land on something already there is red.
    const o = outlineOf(project.prepared, zoom)
    const dx = b.left - o.x, dy = b.top - o.y
    const there = canvasRects(zoom)
    const overs = o.parts.map(p => there.some(t => rectsOverlap({ x: p.x + dx, y: p.y + dy, w: p.w, h: p.h }, t)))
    const anyOver = overs.some(Boolean)
    const parts = o.parts.map((p, i) => {
      const over = overs[i]
      return (
        <div key={i} style={{
          position: 'absolute', left: (p.x - o.x) * zoom, top: (p.y - o.y) * zoom, width: p.w * zoom, height: p.h * zoom,
          borderRadius: p.kind === 'card' ? Math.min(12, 12 * zoom * 4) : 4, boxSizing: 'border-box',
          border: `1px solid ${over ? OVER : 'rgba(255,255,255,0.55)'}`,
          background: over ? 'rgba(255,90,80,0.30)' : p.color, opacity: over ? 1 : 0.55,
        }} />
      )
    })
    const edge = anyOver ? OVER : LINE
    return (
      <div data-place-project style={{
        position: 'absolute', left, top, width: b.w * zoom, height: b.h * zoom, pointerEvents: 'none',
        // Over the cards and their headers: it is what is being aimed.
        zIndex: 600,
      }}>
        {parts}
        <div style={{
          position: 'absolute', inset: -8, border: `1.5px dashed ${edge}`, borderRadius: 10,
          background: anyOver ? 'rgba(255,90,80,0.05)' : 'rgba(120,170,255,0.06)', boxShadow: '0 0 0 1px rgba(0,0,0,0.35)',
        }} />
        <div style={{
          position: 'absolute', left: -8, bottom: '100%', marginBottom: 12, whiteSpace: 'nowrap',
          font: '600 12px system-ui, sans-serif', color: '#fff', background: anyOver ? 'rgba(170,50,45,0.95)' : 'rgba(40,70,120,0.95)',
          border: `1px solid ${edge}`, borderRadius: 6, padding: '3px 8px', textShadow: '0 1px 2px rgba(0,0,0,0.6)',
        }}>
          {project.name}<span style={{ fontWeight: 400, opacity: 0.8 }}>{anyOver ? '  ·  overlaps what is here' : '  ·  click to place, Esc to cancel'}</span>
        </div>
      </div>
    )
  }
  if (placesPoint(kind)) {
    const r = 7
    return (
      <div style={{
        position: 'absolute', left: left - r, top: top - r, width: r * 2, height: r * 2,
        borderRadius: '50%', border: `2px solid ${LINE}`, background: 'rgba(120,170,255,0.25)',
        pointerEvents: 'none', boxSizing: 'border-box',
      }} />
    )
  }
  return (
    <div style={{
      position: 'absolute', left, top, width: b.w * zoom, height: b.h * zoom,
      border: `1.5px dashed ${LINE}`, borderRadius: 6, background: 'rgba(120,170,255,0.08)',
      boxShadow: '0 0 0 1px rgba(0,0,0,0.35)',
      pointerEvents: 'none', boxSizing: 'border-box',
    }} />
  )
}
