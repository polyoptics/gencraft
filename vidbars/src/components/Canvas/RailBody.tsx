// RailBody — the face of a LOOP STRIP (utils/rail), drawn inside the rail's
// own tile: the run arrow across the top, a header over every slot, a
// dashed "drop here" card where a column is empty, the "+" that extends the
// rail at either end, and the results tray at its right end.
//
// The rail only draws its furniture. The cards docked on it are ordinary
// tiles, placed by the sync host (useRailSync) and stacked above the rail
// by FreeNode — so a column here is a solitaire cascade of real cards, and
// this face draws the well they sit in and the header they hang from. The
// few marks that must show OVER the cards (where a drag would land, what
// the run is making, the preview of the next result) live in RailOverlay.
//
// Everything is placed from railLayout, in canvas units, made local by
// subtracting the rail's x/y — the tile's box IS the layout's box. Every
// size is in the rail's unit `u` (createScaleFor at creation), so a rail
// made zoomed out is a usable size there, like a playing card.
//
// Controls stop the primary press (railStyle.stopPrimary); empty areas do
// not, so pressing the rail's body, a header's empty end or the arrow band
// outside its button moves the rail with FreeNode's own drag.

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useFreeNodeStore, type FreeNodeData } from '../../store/freeNodeStore'
import { motionDrawAll, motionPlay, motionRest, setStillAt, useClipMotion, useStillAt } from '../../utils/fx/clipMotion'
import { useRailRunStore } from '../../store/railRunStore'
import { useAuxStore } from '../../utils/fx/aiEffects'
import { useRailUiStore } from '../../store/railUiStore'
import { RAIL_GEOM, RAIL_TRAY, isRail, railDropTarget, railLayout, railMembers, railRows, type RailColumn, type RailDropTarget, type RailSlot, type Rect } from '../../utils/rail'
import { clientToCanvas, createEffectCard } from '../../utils/fx/createEffect'
import { createEffectCardGroup } from '../../utils/effectCards'
import { useBoardsStore } from '../../store/boardsStore'
import { railAtPoint } from './rail/railHit'
import { pictureCardAt } from '../../utils/fx/effectDragOut'
import { railBeforePicture, railComboAt } from '../../utils/fx/railChain'
import { EFFECTS, effectFamily, effectKindOf } from '../../utils/fx/effects'
import { parsePhrases } from '../../utils/fx/aiEffects'
import { DragOutGrip } from '../UI/DragOutGrip'
import { RailOverlay } from './rail/RailOverlay'
import { RailRunArrow } from './rail/RailRunArrow'
import { RailResizeGrip } from './rail/RailResizeGrip'
import { buildRailView, railNodesOf } from './rail/railView'
import { useModelMaps } from '../../three/modelMaps'
import { openRailViewer, railOnViewer, touchRail } from '../../utils/railViewer'
import { useViewport3DStore } from '../../store/viewport3dStore'
import { RAIL_COLORS as C, checkpoint, mixHex, pressButton, railShadow, stop, stopPrimary } from './rail/railStyle'
import { RenameInput } from '../UI/RenameInput'

/** VS15 keeps the warning sign a text glyph, not an emoji. */
const WARN = '⚠︎'
/** The strip's outline as solid colour on its ground: its edge colour
 *  (white at 0.09), and the accent (0.55) while a Viewer shows it. */
const RING_EDGE = mixHex('#ffffff', C.ground, 0.09)
const RING_SHOWN = mixHex('#8fd3ff', C.ground, 0.55)

/** A rect in the rail's own coordinates (CSS px inside the tile). */
type Local = { left: number; top: number; width: number; height: number }

/** Every result's file in a rail's tray, pile order — for Shift-drag-out. */
function trayUrls(railId: string): string[] {
  const tray = railMembers(useFreeNodeStore.getState().nodes).get(railId)?.get(RAIL_TRAY) ?? []
  return tray.flatMap(n => (n.imageUrl ? [n.imageUrl] : []))
}

/** The smallest a line of information gets on screen, in px: the rail's type
 *  is in its unit, so it shrinks with the zoom until it would vanish. */
const MIN_TEXT_PX = 8

export const RailBody: React.FC<{
  id: string; node: FreeNodeData; hovered: boolean
  /** The zoom the tile is drawn at (its pin's scale when pinned). */
  zoom: number
}> = ({ id, hovered, zoom }) => {
  const list = useFreeNodeStore(useShallow(s => railNodesOf(s.nodes, id)))
  const run = useRailRunStore(s => s.run[id])
  // Docked to a Viewer and the strip it shows? Read live: the Viewer and
  // the other strips move independently of this one.
  const onViewer = useFreeNodeStore(s => {
    const r = s.nodes[id]
    if (!r) return false
    const vw = useViewport3DStore.getState().windows
    return Object.keys(vw).length > 0 && railOnViewer(r, s.nodes, vw, zoom, useRailUiStore.getState().active)
  })
  useRailUiStore(s => s.active[0])
  useViewport3DStore(s => s.windows)
  const preview = useRailRunStore(s => s.preview[id])
  // An empty results tray takes the preview's shape (utils/rail
  // setTrayAspect): a new shape lays the rail out again.
  const previewShape = preview?.canvas && preview.canvas.width > 0 ? preview.canvas.height / preview.canvas.width : 0
  // (A docked model's colour maps land once read: the count follows.)
  const mapsRead = useModelMaps(s => s.version)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const view = useMemo(() => buildRailView(id, list), [id, list, previewShape, mapsRead])
  // Only drags aimed at THIS rail re-render it.
  const drop = useRailUiStore(s => (s.drop && s.drop.target.railId === id ? s.drop : null))

  // The world layer the tile lives in — where RailOverlay portals to. Found
  // once the face is attached (a stable callback ref: it runs on mount and
  // unmount only); the tile never changes parent while this face lives.
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [world, setWorld] = useState<HTMLElement | null>(null)
  const attach = useCallback((el: HTMLDivElement | null) => {
    rootRef.current = el
    setWorld(el?.parentElement?.parentElement ?? null)
  }, [])
  // Step back over the tile's border, so local (0, 0) is the tile's outer
  // corner — where railLayout's box starts. Re-measured after every render
  // and written straight to the element: the border follows the zoom, and a
  // stale step-back would shear the face off the cards the sync host placed
  // in canvas units.
  useLayoutEffect(() => {
    const el = rootRef.current, tile = el?.parentElement
    if (!el || !tile) return
    const left = `${-tile.clientLeft}px`, top = `${-tile.clientTop}px`
    if (el.style.left !== left) el.style.left = left
    if (el.style.top !== top) el.style.top = top
  })

  const running = !!run?.running
  const runCurrent = run?.current
  const runIds = run?.currentIds
  // What the run is making now: its pictures (the run's own record of them
  // first — it read the combinations when Run was pressed) and the equation
  // they make, for the line under the arrow.
  const busy = useMemo(() => {
    if (!running || !view) return null
    let combo: ReturnType<typeof railComboAt> = null
    try { combo = runCurrent != null ? railComboAt(view.rail, view.members, runCurrent) : null } catch { combo = null }
    const ids = runIds ?? combo?.sourceIds ?? null
    if (!ids) return null
    if (combo && combo.sourceIds.join('\n') === ids.join('\n')) return { ids, label: combo.label }
    // The columns changed since Run: name the pictures the run really uses.
    const byId = new Map(list.map(n => [n.id, n]))
    return { ids, label: ids.map(i => byId.get(i)?.label || 'picture').join(' · ') }
  }, [running, view, runCurrent, runIds, list])

  if (!view) return null
  const { rail, layout: L, members, warnings, roles } = view
  const u = L.unit
  const loc = (r: Rect): Local => ({ left: r.x - rail.x, top: r.y - rail.y, width: r.width, height: r.height })
  /** A rect grown by `d` on every side. */
  const grow = (r: Rect, d: number): Rect => ({ x: r.x - d, y: r.y - d, width: r.width + 2 * d, height: r.height + 2 * d })
  const bodyOf = (c: RailColumn): Rect => ({ x: c.x, y: c.bodyTop, width: c.width, height: c.bodyBottom - c.bodyTop })

  const slots = rail.rail?.slots ?? []
  const dropSlot = drop?.target.kind === 'column' ? drop.target.slotId : null
  const busySlots = new Map<string, 'subject' | 'partner'>()
  busy?.ids.forEach((bid, k) => {
    const col = L.columns.find(c => c.cards.some(b => b.id === bid))
    if (col && !busySlots.has(col.slotId)) busySlots.set(col.slotId, k === 0 ? 'subject' : 'partner')
  })

  /** What a role column is to the run, for its name's tooltip. */
  const roleNote = (slotId: string): string => {
    if (warnings[slotId]) return warnings[slotId]
    if (roles.subject === slotId) return 'The subject — every result starts from one of these pictures'
    const cardSlot = roles.partners[slotId]
    const card = cardSlot ? members?.get(cardSlot)?.[0] : undefined
    if (card) {
      const d = EFFECTS[effectKindOf(card)]
      return `Mixed in by the ${d.glyph} ${d.label} card before it`
    }
    return 'A column of pictures'
  }
  /** A new column's name: what it most likely holds. One added after a
   *  blend card is what that card mixes in. */
  const newColumnName = (at: 'start' | 'end'): string => {
    const last = slots[slots.length - 1]
    const card = at === 'end' && last?.kind === 'card' ? members?.get(last.id)?.[0] : undefined
    return card && EFFECTS[effectKindOf(card)].blend ? 'Texture' : 'Pictures'
  }

  const trayCards = members?.get(RAIL_TRAY) ?? []
  const lastResult = trayCards[trayCards.length - 1]
  const before = railBeforePicture(view.rail, view.members)
  const ghost = !running && view.count > 0 && preview?.canvas
    ? { canvas: preview.canvas, stale: preview.running, before }
    : null
  const rowTop = L.tray.head.y - rail.y
  const pad = RAIL_GEOM.pad * u
  // Shown on a Viewer (utils/railViewer): a quiet accent round the strip.
  const shown = onViewer

  return (
    <div
      ref={attach}
      data-rail-body={id}
      data-rail-on-viewer={shown ? 'true' : undefined}
      // Any press inside makes this the active strip a Viewer shows.
      onPointerDownCapture={() => touchRail(id)}
      style={{
        // left/top: set by the layout effect above (the tile's border).
        position: 'absolute', width: L.box.width, height: L.box.height,
        // The outline is the body's own colour showing round the ground laid
        // over it (below), not a border or an inset shadow: either of those
        // makes the browser paint every pixel of the whole strip again in
        // the tilted view, where a big strip is drawn at full size, and the
        // pictures ran out of room and vanished (Brian 2026-11-01).
        background: shown ? RING_SHOWN : RING_EDGE, borderRadius: 14 * u,
        boxShadow: shown ? `0 0 ${10 * u}px rgba(143,211,255,0.18)` : 'none',
        color: '#fff', userSelect: 'none', lineHeight: 1.2,
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <div data-rail-ground aria-hidden style={{
        position: 'absolute', inset: 1.5 * u, borderRadius: 12.5 * u,
        background: C.ground, pointerEvents: 'none',
      }} />
      {/* ── The rail proper: the band every header hangs on. ── */}
      <div data-rail-band style={{
        position: 'absolute', left: pad / 2, right: pad / 2, top: rowTop - 4 * u,
        height: (RAIL_GEOM.headH + 8) * u, background: C.track, borderRadius: 10 * u,
      }} />

      {/* ── Column wells, behind the cards. A well lights while a drag
              would land in it, or while the run is taking its pictures. ── */}
      {L.columns.map(col => {
        if (col.kind === 'card') {
          const warn = !!warnings[col.slotId]
          return (
            <div key={col.slotId} style={{
              position: 'absolute', ...loc(grow(bodyOf(col), 4 * u)), borderRadius: 12 * u,
              background: 'rgba(255,255,255,0.03)',
              border: `${u}px solid ${warn ? 'rgba(242,184,75,0.55)' : 'rgba(255,255,255,0.08)'}`,
            }} />
          )
        }
        const busyAs = busySlots.get(col.slotId)
        const border = dropSlot === col.slotId ? `${2 * u}px solid ${C.drop}`
          : busyAs === 'subject' ? `${2 * u}px solid ${C.orangeHi}`
          : busyAs === 'partner' ? `${1.5 * u}px solid ${C.orange}`
          : `${u}px solid rgba(255,255,255,0.05)`
        return (
          <div key={col.slotId} data-rail-well={col.slotId} data-rail-busy-col={busyAs} style={{
            position: 'absolute', ...loc(grow(bodyOf(col), 4 * u)), borderRadius: 12 * u,
            background: 'rgba(255,255,255,0.025)', border,
          }} />
        )
      })}

      {/* ── Empty columns: a card-shaped outline to drop onto. ── */}
      {L.columns.map(col => col.kind === 'role' && col.empty && (
        <div key={col.slotId} data-rail-empty={col.slotId} style={{
          position: 'absolute', ...loc(bodyOf(col)), borderRadius: 10 * u,
          border: `${1.5 * u}px dashed ${dropSlot === col.slotId ? C.drop : 'rgba(255,255,255,0.22)'}`,
          background: dropSlot === col.slotId ? 'rgba(143,211,255,0.08)' : 'transparent',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          gap: 5 * u, padding: 10 * u, textAlign: 'center',
          fontSize: 11 * u, color: 'rgba(255,255,255,0.5)',
        }}>
          <span>Drop pictures here</span>
          {warnings[col.slotId] && (
            <span style={{ fontSize: Math.max(9 * u, MIN_TEXT_PX / zoom), lineHeight: 1.3, color: C.amber }}>{warnings[col.slotId]}</span>
          )}
        </div>
      ))}
      {/* ── Side inputs (utils/rail): under an effect card, a spot for each
              input it takes and has not been given — what to tuck there. ── */}
      {[...L.columns, ...L.rows.flatMap(r => r.columns)].map(col => col.kind === 'card' && col.needSpots?.map(({ need, box }) => {
        const card = members?.get(col.slotId)?.[0]
        const def = card ? EFFECTS[effectKindOf(card)] : null
        // What it draws on without an input: the nearest Segment card before
        // it in its own row (as aiEffects reads it), else the whole picture.
        const row = [slots, ...(rail.rail?.rows ?? [])].find(r => r.some(sl => sl.id === col.slotId)) ?? []
        const before = row.slice(0, row.findIndex(sl => sl.id === col.slotId)).reverse()
          .map(sl => members?.get(sl.id)?.[0]).find(c => c && effectKindOf(c) === 'segment')
        const named = before ? Object.keys(parsePhrases(before.effect?.text)).join(', ') : ''
        const drawsOn = named ? `"${named}"` : 'the whole picture'
        const lit = drop?.target.kind === 'input' && drop.target.slotId === col.slotId
        const hint = need === 'depth' ? (def?.blend ? 'drop a Depth card: mixes its depth' : 'made for it, or drop a Depth card')
          : def?.blend ? 'drop a Segment card: mixes its mask'
          : def?.needs ? `draws on ${drawsOn}, or drop a Segment card`
          : 'drop a Segment card to limit it to a mask'
        return (
          // A button: a click puts a new card of the right kind there (a
          // Depth card for depth, a Segment card for a mask), as its input.
          <button key={`${col.slotId}-${need}`} type="button" data-rail-need={need}
            title={need === 'depth' ? 'Click: a new Depth card here' : 'Click: a new Segment card here'}
            onPointerDown={stopPrimary}
            onMouseDown={pressButton}
            onDoubleClick={stop}
            onClick={e => { e.stopPropagation(); createEffectCard(need === 'depth' ? 'depth' : 'segment', { rail: { railId: id, kind: 'input', slotId: col.slotId } }) }}
            style={{
            position: 'absolute', ...loc(box), borderRadius: 8 * u, boxSizing: 'border-box', margin: 0,
            border: `${1.2 * u}px dashed ${lit ? C.drop : 'rgba(255,255,255,0.2)'}`,
            background: lit ? 'rgba(143,211,255,0.08)' : 'transparent',
            display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'center', padding: `0 ${8 * u}px`,
            color: 'rgba(255,255,255,0.55)', lineHeight: 1.25, overflow: 'hidden', cursor: 'pointer',
            fontFamily: 'inherit', textAlign: 'left',
          }}>
            <span style={{ fontSize: Math.max(10 * u, MIN_TEXT_PX / zoom), fontWeight: 600 }}>needs {need}</span>
            <span style={{ fontSize: Math.max(8 * u, MIN_TEXT_PX / zoom), opacity: 0.8, whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>{hint}</span>
          </button>
        )
      }))}
      {/* ── Look rows (utils/rail RailData.rows): each another look on the
              strip's picture — its effect cards, a spot at its end to drop
              one, and its label (Look 2, 3 …) with ×. A Combine card in the
              strip's row lays them over its picture. Then "+ Add a look". ── */}
      {L.rows.map(r => {
        // The looks only show through a Combine card in the strip's own row.
        const combined = slots.some(sl => { const c = members?.get(sl.id)?.[0]; return !!c && effectKindOf(c) === 'combine' })
        return (
        <React.Fragment key={`look-${r.index}`}>
          <div style={{
            position: 'absolute', left: pad / 2, right: pad / 2, top: r.band.y - rail.y - 4 * u,
            height: (RAIL_GEOM.headH + 8) * u, background: C.track, borderRadius: 10 * u, opacity: 0.75,
          }} />
          <div data-rail-look={r.index} style={{
            position: 'absolute', ...loc(r.label), display: 'flex', flexDirection: 'column', alignItems: 'center',
            gap: 6 * u, paddingTop: 4 * u, color: 'rgba(255,255,255,0.7)',
          }}>
            <span style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)', fontSize: Math.max(11 * u, MIN_TEXT_PX / zoom), fontWeight: 600, whiteSpace: 'nowrap' }}>
              Look {r.index + 1}
            </span>
            <button
              type="button"
              title="Remove this look (its cards come off the strip)"
              onPointerDown={stopPrimary}
              onMouseDown={pressButton}
              onDoubleClick={stop}
              onClick={e => { e.stopPropagation(); checkpoint(); useFreeNodeStore.getState().removeRailRow(id, r.index) }}
              style={{
                width: 20 * u, height: 20 * u, padding: 0, border: 'none', borderRadius: 10 * u, cursor: 'pointer',
                background: 'rgba(255,255,255,0.08)', color: 'rgba(255,255,255,0.7)', fontSize: 13 * u, lineHeight: 1,
              }}
            >×</button>
          </div>
          {r.columns.map(col => {
            const card = members?.get(col.slotId)?.[0]
            return card ? <CardHead key={col.slotId} card={card} rect={loc(col.head)} u={u} warning={warnings[col.slotId]} /> : null
          })}
          <div data-rail-look-end={r.index} style={{
            position: 'absolute', ...loc(r.end), borderRadius: 10 * u, boxSizing: 'border-box',
            border: `${1.5 * u}px dashed ${drop?.target.kind === 'row' && drop.target.row === r.index ? C.drop : 'rgba(255,255,255,0.22)'}`,
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 10 * u, textAlign: 'center',
            fontSize: Math.max(10 * u, MIN_TEXT_PX / zoom), color: combined ? 'rgba(255,255,255,0.5)' : C.amber, pointerEvents: 'none',
          }}>{!combined ? 'Add a Combine card to the first row to use these looks'
            : r.columns.length ? 'Drop another effect card' : 'Drop effect cards for this look: a Segment card first sets where it goes'}</div>
        </React.Fragment>
        )
      })}
      <button
        type="button"
        data-rail-add-look
        title="Add a look: another row of effect cards on the same picture. A Combine card in the first row lays the looks over it, each in its Segment card's mask"
        onPointerDown={stopPrimary}
        onMouseDown={pressButton}
        onDoubleClick={stop}
        onClick={e => { e.stopPropagation(); checkpoint(); useFreeNodeStore.getState().addRailRow(id) }}
        style={{
          position: 'absolute', ...loc(L.addRow), boxSizing: 'border-box', padding: 0, margin: 0,
          border: `${1.2 * u}px dashed rgba(255,255,255,${hovered ? 0.3 : 0.15})`, borderRadius: 8 * u,
          background: 'transparent', color: `rgba(255,255,255,${hovered ? 0.75 : 0.45})`,
          fontFamily: 'inherit', fontSize: Math.max(11 * u, MIN_TEXT_PX / zoom), cursor: 'pointer',
        }}
      >+ Add a look</button>
      {L.tray.empty && !ghost && (
        <div style={{
          position: 'absolute', ...loc(bodyOf(L.tray)), borderRadius: 10 * u,
          border: `${1.5 * u}px dashed rgba(216,90,48,0.35)`,
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 10 * u, textAlign: 'center',
          fontSize: 11 * u, color: 'rgba(255,255,255,0.42)',
        }}>Results land here</div>
      )}

      {/* ── What each card made: the picture after it, over the card. ── */}
      {L.columns.map(col => {
        const card = col.kind === 'card' && col.made ? members?.get(col.slotId)?.[0] : undefined
        return card && col.made ? <MadeTile key={`made-${col.slotId}`} card={card} rect={loc(col.made)} u={u} canvas={preview?.steps?.get(card.id)} /> : null
      })}

      {/* ── Headers. ── */}
      {L.columns.map(col => {
        if (col.kind === 'card') {
          const card = members?.get(col.slotId)?.[0]
          return card
            ? <CardHead key={col.slotId} card={card} rect={loc(col.head)} u={u} warning={warnings[col.slotId]} />
            : null
        }
        return col.slot && (
          <RoleHead
            key={col.slotId}
            railId={id}
            slot={col.slot}
            rect={loc(col.head)}
            u={u}
            count={col.cards.length}
            warning={warnings[col.slotId]}
            note={roleNote(col.slotId)}
          />
        )
      })}
      <TrayHead
        railId={id}
        rect={loc(L.tray.head)}
        u={u}
        count={trayCards.length}
        lastUrl={lastResult?.imageUrl ?? null}
        hovered={hovered}
        hasBefore={!!before}
        pinned={!!rail.pin}
      />

      {/* ── Extend the rail at either end. ── */}
      <PlusButton railId={id} at="start" rect={loc(L.plusStart)} u={u} hovered={hovered} name={newColumnName('start')} />
      <PlusButton railId={id} at="end" rect={loc(L.plusEnd)} u={u} hovered={hovered} name={newColumnName('end')} />

      {/* ── Into the tray: the recipe's output flows right. ── */}
      <svg
        width={12 * u} height={22 * u}
        style={{
          position: 'absolute', pointerEvents: 'none', opacity: 0.6,
          left: (L.plusEnd.x + L.plusEnd.width + L.tray.x) / 2 - rail.x - 5 * u,
          top: L.plusEnd.y + L.plusEnd.height / 2 - rail.y - 11 * u,
        }}
      >
        <path d={`M ${1.5 * u} ${1.5 * u} L ${10 * u} ${11 * u} L ${1.5 * u} ${20.5 * u}`}
              fill="none" stroke={C.orange} strokeWidth={2.5 * u} strokeLinecap="round" strokeLinejoin="round" />
      </svg>

      <RailRunArrow
        railId={id}
        rect={loc(L.arrow)}
        u={u}
        minFont={MIN_TEXT_PX / zoom}
        label={rail.label || 'Loop strip'}
        count={view.count}
        run={run}
        previewError={preview?.error}
        currentLabel={run?.note ? `${busy?.label ? `${busy.label} — ` : ''}${run.note}` : busy?.label ?? null}
      />

      {/* A clip in the subject column plays: its controls ride the arrow
          band, just past the strip's name (RailRunArrow's label width). */}
      <div data-rail-motion style={{
        position: 'absolute', display: 'flex', alignItems: 'center', gap: 4 * u,
        left: L.arrow.x - rail.x + Math.min(150 * u, L.arrow.width * 0.3) + 14 * u,
        top: L.arrow.y - rail.y + 6 * u, height: 18 * u,
      }}>
        <MotionControls railId={id} u={u} />
      </div>

      <RailResizeGrip railId={id} width={L.box.width} height={L.box.height} u={u} hovered={hovered} />
      {/* The results tray scales on its own: judge the results big while
          the inputs stay as they are. */}
      <RailResizeGrip
        railId={id} scales="tray" u={u} hovered={hovered}
        width={L.tray.width} height={L.tray.bodyBottom - L.tray.bodyTop}
        at={{ left: L.tray.x + L.tray.width - rail.x + 4 * u, top: L.tray.bodyBottom - rail.y + 4 * u }}
      />

      {world && (
        <RailOverlay
          host={world}
          railId={id}
          layout={L}
          slots={slots}
          drop={drop}
          busyIds={busy?.ids ?? null}
          ghost={ghost}
        />
      )}
    </div>
  )
}

// ── Headers ─────────────────────────────────────────────────────────────

/** A header chip's shared box. */
const chip = (rect: Local, u: number, background: string): React.CSSProperties => ({
  position: 'absolute', ...rect, boxSizing: 'border-box',
  display: 'flex', alignItems: 'center', gap: 4 * u, padding: `0 ${6 * u}px`,
  background, borderRadius: 8 * u, overflow: 'hidden', whiteSpace: 'nowrap',
})

/** A small round count. */
const Badge: React.FC<{ u: number; title?: string; fixedWidth?: number; children: React.ReactNode }> = ({ u, title, fixedWidth, children }) => (
  <span title={title} style={{
    flex: '0 0 auto', height: 17 * u, boxSizing: 'border-box',
    ...(fixedWidth ? { width: fixedWidth * u } : { minWidth: 17 * u, padding: `0 ${4 * u}px` }),
    borderRadius: 8.5 * u, background: 'rgba(255,255,255,0.12)',
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    fontSize: 10 * u, fontWeight: 700, lineHeight: 1, fontVariantNumeric: 'tabular-nums',
    color: 'rgba(255,255,255,0.8)',
  }}>{children}</span>
)

/** Where a slot dragged by its header would go: a place on a loop strip
 *  — a row of this strip or (an effect) another's: the strip's own row, a
 *  look row, or under an effect as its side input (utils/rail
 *  railDropTarget) — or, an effect let go on a picture card, the end of
 *  that card's effect stack. */
type SlotDrop = { kind: 'rail'; target: RailDropTarget } | { kind: 'card'; groupId: string }

/** Where on rail `railId` a slot let go at canvas (cx, cy) goes: for an
 *  effect (`tile`), the strip's own drop target — any row, or a side
 *  input; for a pictures column, a place in the strip's own row (row 0,
 *  the only row that has columns). */
function slotTarget(railId: string, cx: number, cy: number, tile: FreeNodeData | undefined): RailDropTarget | null {
  const nodes = useFreeNodeStore.getState().nodes
  const rail = nodes[railId]
  if (!isRail(rail)) return null
  const L = railLayout(rail, railMembers(nodes).get(railId))
  if (!L) return null
  if (tile) return railDropTarget(L, rail, { x: cx, y: cy }, tile)
  const centre = new Map(L.columns.map(c => [c.slotId, c.x + c.width / 2]))
  let i = 0
  rail.rail.slots.forEach((sl, k) => { const c = centre.get(sl.id); if (c !== undefined && c < cx) i = k + 1 })
  return { railId, kind: 'row', insertAt: i }
}

/** Would `t` leave slot `slotId` of rail `railId` where it is? */
function staysPut(railId: string, slotId: string, t: RailDropTarget): boolean {
  if (t.railId !== railId || t.kind !== 'row') return false
  const rail = useFreeNodeStore.getState().nodes[railId]
  if (!isRail(rail)) return false
  const rows = railRows(rail.rail)
  const fromRow = rows.findIndex(r => r.some(sl => sl.id === slotId))
  if (fromRow !== (t.row ?? 0)) return false
  const from = rows[fromRow].findIndex(sl => sl.id === slotId)
  return (t.insertAt > from ? t.insertAt - 1 : t.insertAt) === from
}

/** Press on a slot's header — an effect step or a column of pictures — to
 *  drag it: the strip marks where it would go (railUiStore), and letting
 *  go moves it there with what is docked in it, settings and all. A
 *  pictures column moves along the strip's own row. An effect goes
 *  anywhere a dragged effect card would: along its row, down or up into
 *  another row of the strip (a look row), onto another strip, under an
 *  effect as its side input — or onto a picture card on the canvas, the
 *  end of its effect stack. One undo step; none if it ends where it began. */
function slotDragDown(railId: string, slotId: string) {
  return (e: React.PointerEvent) => {
    if (e.button !== 0) return
    // The header owns the press: no rail move, no marquee.
    e.stopPropagation()
    const x0 = e.clientX, y0 = e.clientY
    const tile = () => Object.values(useFreeNodeStore.getState().nodes)
      .find(n => n.type === 'effect' && n.railDock?.railId === railId && n.railDock.slotId === slotId)
    const isEffect = !!tile()
    let moved = false
    let drop: SlotDrop | null = null
    const ui = () => useRailUiStore.getState()
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return
      moved = true
      const { cx, cy } = clientToCanvas(ev.clientX, ev.clientY)
      // Over a strip: this one, or (an effect) any other.
      const over = railAtPoint(ev.clientX, ev.clientY, useFreeNodeStore.getState().nodes)
      const t = over && (over === railId || isEffect) ? slotTarget(over, cx, cy, tile()) : null
      if (t) {
        drop = { kind: 'rail', target: t }
        ui().setDrop({ target: t, draggedId: slotId })
        return
      }
      if (ui().drop?.draggedId === slotId) ui().setDrop(null)
      const card = isEffect ? pictureCardAt(ev.clientX, ev.clientY) : null
      drop = card ? { kind: 'card', groupId: card } : null
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      if (ui().drop?.draggedId === slotId) ui().setDrop(null)
      const d = drop as SlotDrop | null
      if (!moved || !d) return
      const fs = useFreeNodeStore.getState()
      const t = tile()
      if (d.kind === 'card') {
        // Off the strip, onto the canvas: an effect card at the end of
        // that picture card's stack, same settings, switches and all.
        if (!t?.effect) return
        checkpoint()
        const gid = createEffectCardGroup(t.effect.kind, { after: d.groupId })
        useBoardsStore.setState(st => ({ groups: st.groups.map(g => g.id === gid ? { ...g, effect: { ...t.effect! } } : g) }))
        fs.deleteFreeNode(t.id)
        fs.removeRailSlot(railId, slotId)
        return
      }
      if (staysPut(railId, slotId, d.target)) return
      checkpoint()
      // An effect docks there — the store takes its slot from whichever
      // row held it, its side inputs going along. A pictures column moves
      // along the strip's own row.
      if (t) fs.dockToRail([t.id], d.target)
      else if (d.target.kind === 'row') fs.moveRailSlot(railId, slotId, d.target.insertAt)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
}

/** A role column's header: its name (double-click to rename), each / pick
 *  one, how many cards it holds — or an × to remove it while it is empty —
 *  and a warning when the run passes it by. */
const RoleHead: React.FC<{
  railId: string
  slot: RailSlot
  rect: Local
  u: number
  count: number
  warning?: string
  /** What the column is to the run (tooltip). */
  note: string
}> = ({ railId, slot, rect, u, count, warning, note }) => {
  const [draft, setDraft] = useState<string | null>(null)
  /** Enter, Escape and the blur that follows them each end the edit; only
   *  the first may commit, or a rename would take two undo steps. */
  const settled = useRef(true)
  const name = slot.name || 'Pictures'
  const mode = slot.mode === 'pick' ? 'pick' : 'each'
  const shadow = railShadow(u)

  const finish = (save: boolean) => {
    if (settled.current) return
    settled.current = true
    const v = draft?.trim()
    setDraft(null)
    if (save && v && v !== name) {
      checkpoint()
      useFreeNodeStore.getState().setRailSlot(railId, slot.id, { name: v })
    }
  }

  return (
    <div data-rail-head={slot.id} onPointerDown={slotDragDown(railId, slot.id)} style={{
      ...chip(rect, u, C.head), cursor: 'grab',
      boxShadow: warning ? `inset 0 ${-2 * u}px 0 ${C.amber}` : `inset 0 0 0 ${u}px rgba(255,255,255,0.05)`,
    }}>
      {draft !== null ? (
        <RenameInput
          data-rail-rename
          autoFocus
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onFocus={e => e.currentTarget.select()}
          onBlur={() => finish(true)}
          onKeyDown={e => {
            e.stopPropagation()
            if (e.key === 'Enter') finish(true)
            else if (e.key === 'Escape') finish(false)
          }}
          onPointerDown={stop}
          onDoubleClick={stop}
          style={{
            flex: '1 1 auto', minWidth: 0, height: 20 * u, padding: `0 ${2 * u}px`, margin: 0,
            background: 'rgba(255,255,255,0.08)', color: '#fff', border: 'none',
            borderBottom: `${u}px solid rgba(255,255,255,0.4)`, borderRadius: 0, outline: 'none',
            fontFamily: 'inherit', fontSize: 13 * u, fontWeight: 600,
          }}
        />
      ) : (
        <>
          <span
            data-rail-name
            title={`${note}\nDrag to move the column · double-click to rename`}
            onPointerDown={slotDragDown(railId, slot.id)}
            onMouseDown={stopPrimary}
            onDoubleClick={e => { e.stopPropagation(); settled.current = false; setDraft(name) }}
            style={{
              flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
              fontSize: 13 * u, fontWeight: 600, textShadow: shadow, cursor: 'grab',
            }}
          >{name}</span>
          {/* The header's empty middle moves the rail like its body does. */}
          <span style={{ flex: '1 1 0', alignSelf: 'stretch' }} />
        </>
      )}

      <button
        type="button"
        data-rail-mode={mode}
        title={mode === 'each'
          ? 'Each: the run takes every card in this column.\nClick for pick one.'
          : 'Pick one: the run takes only the face-up card — the bottom one.\nDrag another card to the bottom to switch. Click for each.'}
        onPointerDown={stopPrimary}
        onMouseDown={pressButton}
        onDoubleClick={stop}
        onClick={e => {
          e.stopPropagation()
          checkpoint()
          useFreeNodeStore.getState().setRailSlot(railId, slot.id, { mode: mode === 'each' ? 'pick' : 'each' })
        }}
        style={{
          flex: '0 0 auto', height: 17 * u, padding: `0 ${5 * u}px`, margin: 0, borderRadius: 8.5 * u,
          border: `${u}px solid ${mode === 'pick' ? C.orange : 'rgba(255,255,255,0.2)'}`,
          background: mode === 'pick' ? 'rgba(216,90,48,0.22)' : 'rgba(255,255,255,0.1)',
          color: '#fff', fontFamily: 'inherit', fontSize: 9 * u, fontWeight: 600, lineHeight: 1,
          cursor: 'pointer',
        }}
      >{mode === 'each' ? 'each' : 'pick one'}</button>

      {count > 0 ? (
        <Badge u={u} title={`${count} card${count === 1 ? '' : 's'} — the run takes ${mode === 'each' ? (count === 1 ? 'it' : 'every one') : 'the face-up one'}`}>{count}</Badge>
      ) : (
        <button
          type="button"
          data-rail-remove={slot.id}
          title="Remove this empty column"
          onPointerDown={stopPrimary}
          onMouseDown={pressButton}
          onDoubleClick={stop}
          onClick={e => {
            e.stopPropagation()
            checkpoint()
            useFreeNodeStore.getState().removeRailSlot(railId, slot.id)
          }}
          style={{
            flex: '0 0 auto', width: 17 * u, height: 17 * u, padding: 0, margin: 0, borderRadius: 8.5 * u,
            border: 'none', background: 'rgba(255,255,255,0.08)', color: 'rgba(255,255,255,0.7)',
            fontFamily: 'inherit', fontSize: 13 * u, lineHeight: 1, cursor: 'pointer',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          }}
        >×</button>
      )}

      {warning && (
        <span data-rail-warning title={warning} style={{ flex: '0 0 auto', color: C.amber, fontSize: 12 * u, lineHeight: 1 }}>{WARN}</span>
      )}
    </div>
  )
}

/** The picture a card made: the strip's picture as it stands after that
 *  card, over the card itself, so the row of them reads left to right as
 *  the picture being built (Brian 2026-12-14: "It's not showing me what
 *  I'm building"). Dim with a word while there is none; the kind's colour
 *  sweeps down it while the card draws. Not a control. */
const MadeTile: React.FC<{ card: FreeNodeData; rect: Local; u: number; canvas?: HTMLCanvasElement }> = ({ card, rect, u, canvas }) => {
  const kind = effectKindOf(card)
  const fam = effectFamily(kind)
  const busy = useAuxStore(s => s.busy[card.id])
  const tone = useAuxStore(s => s.tone[card.id] ?? '')
  const off = !!card.effect?.off
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = host.current
    if (!el) return
    if (!canvas) { el.replaceChildren(); return }
    // A copy: the same canvas cannot sit in two places (a Viewer may hold it).
    const c = document.createElement('canvas')
    c.width = canvas.width; c.height = canvas.height
    c.getContext('2d')?.drawImage(canvas, 0, 0)
    c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;object-fit:contain'
    el.replaceChildren(c)
  }, [canvas])
  const word = off ? 'Switched off' : busy === 'drawing' ? 'Drawing…' : busy === 'waiting' ? 'Waiting its turn'
    : tone === 'error' ? 'Could not draw' : tone === 'need' ? 'Needs a card' : canvas ? '' : 'Nothing yet'
  return (
    <div data-rail-made={card.id} data-rail-made-state={word || 'made'} style={{
      position: 'absolute', ...rect, boxSizing: 'border-box', borderRadius: 8 * u, overflow: 'hidden',
      background: '#0e0f16', border: `${1.5 * u}px solid ${fam.color}`, pointerEvents: 'none',
    }}>
      <div ref={host} style={{ position: 'absolute', inset: 0, opacity: off || tone ? 0.3 : busy === 'waiting' ? 0.45 : 1 }} />
      {busy === 'drawing' && !off && (
        <div style={{
          position: 'absolute', left: 0, right: 0, top: 0, height: '100%', transformOrigin: 'top',
          background: `linear-gradient(${fam.color}00, ${fam.color}aa)`, borderBottom: `${2 * u}px solid ${fam.color}`,
          animation: 'fx-made 1.6s ease-in-out infinite',
        }} />
      )}
      <span style={{
        position: 'absolute', left: 5 * u, top: 5 * u, padding: `${1.5 * u}px ${4 * u}px`, borderRadius: 3 * u,
        background: fam.color, color: '#14151c', fontSize: 8 * u, fontWeight: 800, letterSpacing: 0.6 * u, lineHeight: 1,
      }}>MADE</span>
      {word && (
        <span style={{
          position: 'absolute', left: 0, right: 0, bottom: 0, padding: `${3 * u}px ${6 * u}px`, textAlign: 'center',
          background: tone === 'error' && !off && !busy ? '#b3262d' : 'rgba(10,11,18,0.72)', color: '#fff', fontSize: 10 * u, fontWeight: 700,
        }}>{word}</span>
      )}
    </div>
  )
}

/** A card slot's label band: the operator, as a calculator key reads — a
 *  blend card's glyph big (× multiply, + screen, ◧ overlay), any other
 *  effect's glyph beside its name. Not a control: pressing it moves the rail. */
const CardHead: React.FC<{ card: FreeNodeData; rect: Local; u: number; warning?: string }> = ({ card, rect, u, warning }) => {
  const def = EFFECTS[effectKindOf(card)]
  const fam = effectFamily(def.kind)
  const dock = card.railDock
  return (
    <div
      data-rail-card-head={def.kind}
      data-rail-card-id={card.id}
      onPointerDown={dock ? slotDragDown(dock.railId, dock.slotId) : undefined}
      title={warning ?? `Step ${fam.step}, ${fam.word}: ${fam.does}. ${fam.speed}${def.blend ? '. Mixes in the column right after it' : ''}`}
      style={{
        ...chip(rect, u, mixHex(def.color, C.ground, 0.24)),
        justifyContent: 'center', gap: 5 * u, cursor: 'grab',
        boxShadow: warning ? `inset 0 ${-2 * u}px 0 ${C.amber}` : `inset 0 0 0 ${u}px rgba(255,255,255,0.06)`,
      }}
    >
      {/* The step this card is on the strip (1 Find, 2 Draw, 3 Mix, 4
          Finish), in the kind's colour, then its name. A blend card keeps
          its operator sign. */}
      <span data-rail-step={fam.id} style={{
        flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', gap: 3 * u, padding: `${2 * u}px ${5 * u}px`,
        borderRadius: 4 * u, background: fam.color, color: '#14151c', fontSize: 10 * u, fontWeight: 800, letterSpacing: 0.6 * u, lineHeight: 1,
      }}>{fam.step} {fam.word}</span>
      {def.blend && <span style={{ flex: '0 0 auto', color: def.color, lineHeight: 1, fontSize: 18 * u, fontWeight: 700, textShadow: railShadow(u) }}>{def.glyph}</span>}
      <span style={{
        minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
        fontSize: 10 * u, fontWeight: 600, textShadow: railShadow(u),
      }}>{def.label}</span>
      {warning && <span style={{ flex: '0 0 auto', color: C.amber, fontSize: 12 * u, lineHeight: 1 }}>{WARN}</span>}
    </div>
  )
}

/** The strip's effects on or off, the same switch as the Viewer's: lit shows
 *  the result, dimmed the picture before them. */
const FxToggle: React.FC<{ railId: string; u: number }> = ({ railId, u }) => {
  const off = useRailUiStore(s => !!s.fxOff[railId])
  return (
    <button
      type="button"
      data-rail-fx={off ? 'off' : 'on'}
      title="Effects: lit shows the result, dimmed the picture before them"
      onPointerDown={stopPrimary}
      onMouseDown={pressButton}
      onDoubleClick={stop}
      onClick={e => { e.stopPropagation(); useRailUiStore.getState().toggleFx(railId) }}
      style={{
        flex: '0 0 auto', height: 18 * u, padding: `0 ${3 * u}px`, margin: 0, borderRadius: 5 * u,
        border: `${u}px solid ${off ? 'rgba(255,255,255,0.18)' : 'rgba(140,190,255,0.7)'}`,
        background: off ? 'transparent' : 'rgba(46,72,120,0.92)', color: off ? 'rgba(255,255,255,0.45)' : '#cfe2ff',
        fontFamily: 'inherit', fontSize: 10 * u, fontWeight: 700, lineHeight: 1, cursor: 'pointer',
      }}
    >FX</button>
  )
}

/** Opens the strip's Viewer, or brings it forward (openRailViewer). */
const ViewerButton: React.FC<{ railId: string; u: number }> = ({ railId, u }) => (
  <button
    type="button"
    data-rail-open-viewer
    title="Show this strip's result in a Viewer"
    onPointerDown={stopPrimary}
    onMouseDown={pressButton}
    onDoubleClick={stop}
    onClick={e => { e.stopPropagation(); openRailViewer(railId) }}
    style={{
      flex: '0 0 auto', width: 18 * u, height: 18 * u, padding: 0, margin: 0, borderRadius: 5 * u,
      border: `${u}px solid rgba(255,255,255,0.2)`, background: 'transparent',
      color: 'rgba(255,255,255,0.78)', cursor: 'pointer',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}
  >
    <svg width={13 * u} height={13 * u} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="2.5" y="3.5" width="15" height="10.5" rx="1.5" />
      <path d="M8.5 6.5 L12.5 8.75 L8.5 11 Z" fill="currentColor" stroke="none" />
      <path d="M6.5 17 H13.5" />
    </svg>
  </button>
)

/** A clip (a video or GIF) in the subject column: play it through the strip
 *  (utils/fx/clipMotion). ▶ plays, drawing ahead of the playhead; the
 *  count is the frame on show; Draw all draws the whole clip in the
 *  background, lit once every frame is drawn with the strip as it is. Only
 *  there while the subject is a clip; nothing in it moves as it plays. */
const MotionControls: React.FC<{ railId: string; u: number }> = ({ railId, u }) => {
  const key = `rail:${railId}`
  const m = useClipMotion(s => s.byKey[key])
  const at = useStillAt(s => s.at[key] ?? 0)
  if (!m) return null
  const len = Math.max(0, m.end - m.first)
  const all = len > 0 && m.drawn >= len
  const pct = len ? Math.floor((m.drawn / len) * 100) : 0
  const btn = (lit: boolean): React.CSSProperties => ({
    flex: '0 0 auto', height: 18 * u, padding: `0 ${4 * u}px`, margin: 0, borderRadius: 5 * u,
    border: `${u}px solid ${lit ? 'rgba(140,190,255,0.7)' : 'rgba(255,255,255,0.25)'}`,
    background: lit ? 'rgba(46,72,120,0.95)' : 'rgba(20,16,14,0.72)', color: lit ? '#cfe2ff' : 'rgba(255,255,255,0.88)',
    fontFamily: 'inherit', fontSize: 10 * u, fontWeight: 700, lineHeight: 1, cursor: 'pointer', whiteSpace: 'nowrap',
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  })
  const title = m.error ? `Could not play: ${m.error}` : m.note ?? ''
  return (
    <>
      <button
        type="button"
        data-rail-motion-play={m.playing ? 'on' : 'off'}
        title={m.playing ? 'Pause' : 'Play the clip through the strip: it draws ahead of the playhead and keeps what it drew'}
        onPointerDown={stopPrimary}
        onMouseDown={pressButton}
        onDoubleClick={stop}
        onClick={e => { e.stopPropagation(); motionPlay(key, !m.playing) }}
        style={{ ...btn(m.playing), width: 18 * u, padding: 0 }}
      >
        <svg width={9 * u} height={9 * u} viewBox="0 0 10 10" aria-hidden>
          {m.playing
            ? <><rect x="1.5" y="1" width="2.5" height="8" fill="currentColor" /><rect x="6" y="1" width="2.5" height="8" fill="currentColor" /></>
            : <path d="M2 1 L9 5 L2 9 Z" fill="currentColor" />}
        </svg>
      </button>
      <span data-rail-motion-frame title={title || 'The frame on show'} style={{
        flex: '0 0 auto', width: 52 * u, height: 18 * u, lineHeight: `${18 * u}px`, borderRadius: 5 * u, background: 'rgba(20,16,14,0.72)',
        fontSize: 10 * u, fontVariantNumeric: 'tabular-nums', textAlign: 'center',
        color: m.error ? C.amber : 'rgba(255,255,255,0.85)', overflow: 'hidden', whiteSpace: 'nowrap',
      }}>{m.error ? `${WARN} clip` : len ? `${(m.engaged ? m.frame - m.first : Math.round(at * (len - 1))) + 1}/${len}` : '…'}</span>
      {/* Which frame the preview shows: one frame through the strip takes
          seconds, so a look is judged here without drawing the whole clip. */}
      <input
        type="range" min={0} max={1} step={len > 1 ? 1 / (len - 1) : 1} value={at}
        data-rail-still-at
        title="Which frame of the clip the preview shows. Drag to pick one: the preview is drawn on that frame alone, so it comes up in seconds"
        onPointerDown={stopPrimary}
        onMouseDown={e => e.stopPropagation()}
        onDoubleClick={stop}
        onClick={e => e.stopPropagation()}
        onChange={e => { setStillAt(key, Number(e.target.value)); motionRest(key) }}
        onPointerUp={e => e.currentTarget.blur()}
        style={{ flex: '0 0 auto', width: 90 * u, height: 18 * u, margin: 0, accentColor: '#8cbeff', cursor: 'pointer' }}
      />
      <button
        type="button"
        data-rail-motion-draw={all ? 'done' : m.drawAll ? 'drawing' : 'off'}
        title={all ? 'Every frame is drawn with the strip as it is'
          : m.drawAll ? `Drawing the whole clip: ${m.drawn} of ${len} frames. Click to stop`
          : 'Draw the whole clip in the background, so it all plays smoothly'}
        onPointerDown={stopPrimary}
        onMouseDown={pressButton}
        onDoubleClick={stop}
        onClick={e => { e.stopPropagation(); motionDrawAll(key, !m.drawAll) }}
        style={{ ...btn(all || m.drawAll), width: 46 * u }}
      >{all ? 'Drawn' : m.drawAll ? `${pct}%` : 'Draw all'}</button>
    </>
  )
}

/** The tray's header: "Results", how many, FX, the Viewer button, a drag-out
 *  grip for the face-up result (Shift: all of them), and Clear. */
const TrayHead: React.FC<{
  railId: string
  rect: Local
  u: number
  count: number
  lastUrl: string | null
  hovered: boolean
  hasBefore: boolean
  pinned: boolean
}> = ({ railId, rect, u, count, lastUrl, hovered, hasBefore, pinned }) => (
  <div data-rail-tray-head style={{
    ...chip(rect, u, mixHex(C.orange, C.ground, 0.18)),
    boxShadow: `inset 0 0 0 ${u}px rgba(216,90,48,0.3)`,
  }}>
    <span style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 13 * u, fontWeight: 600, textShadow: railShadow(u) }}>Results</span>
    {/* Fixed, room for three digits: what follows must not move as it counts. */}
    <Badge u={u} fixedWidth={22}>{count}</Badge>
    {hasBefore && <FxToggle railId={railId} u={u} />}
    {!pinned && <ViewerButton railId={railId} u={u} />}
    {/* What comes and goes (the grip on hover, Take off with results) sits
        past this, against the far end: the buttons above never move. */}
    <span style={{ flex: '1 1 0', alignSelf: 'stretch' }} />
    <DragOutGrip
      url={lastUrl}
      getUrls={({ all }) => (all ? trayUrls(railId) : [])}
      allLabel="every result in the tray"
      size={16 * u}
      visible={hovered}
    />
    {count > 0 && (
      <button
        type="button"
        data-rail-clear
        title="Set the results down on the canvas, below the strip"
        onPointerDown={stopPrimary}
        onMouseDown={pressButton}
        onDoubleClick={stop}
        onClick={e => {
          e.stopPropagation()
          checkpoint()
          useFreeNodeStore.getState().clearRailTray(railId)
        }}
        style={{
          flex: '0 0 auto', height: 18 * u, padding: `0 ${3 * u}px`, margin: 0, borderRadius: 5 * u,
          border: `${u}px solid rgba(255,255,255,0.2)`, background: 'transparent',
          color: 'rgba(255,255,255,0.78)', fontFamily: 'inherit', fontSize: 10 * u, fontWeight: 600, lineHeight: 1,
          cursor: 'pointer',
        }}
      >Take off</button>
    )}
  </div>
)

/** "+" at either end of the slot row: a new, empty role column there. */
const PlusButton: React.FC<{
  railId: string
  at: 'start' | 'end'
  rect: Local
  u: number
  hovered: boolean
  /** The new column's name. */
  name: string
}> = ({ railId, at, rect, u, hovered, name }) => (
  <button
    type="button"
    data-rail-plus={at}
    title={at === 'start'
      ? 'Add a column at the start — the first column is the subject'
      : 'Add a column at the end — after a ×, + or overlay card it is what that card mixes in'}
    onPointerDown={stopPrimary}
    onMouseDown={pressButton}
    onDoubleClick={stop}
    onClick={e => {
      e.stopPropagation()
      checkpoint()
      useFreeNodeStore.getState().addRailRole(railId, at, name)
    }}
    style={{
      position: 'absolute', ...rect, boxSizing: 'border-box', padding: 0, margin: 0,
      border: `${1.2 * u}px dashed rgba(255,255,255,${hovered ? 0.3 : 0.15})`, borderRadius: 8 * u,
      background: 'transparent', color: `rgba(255,255,255,${hovered ? 0.75 : 0.4})`,
      fontFamily: 'inherit', fontSize: 20 * u, lineHeight: 1, cursor: 'pointer',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      transition: 'color 120ms, border-color 120ms',
    }}
  >+</button>
)
