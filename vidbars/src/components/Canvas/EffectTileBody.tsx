// EffectTileBody — the face of an effect card, laid out like a playing card:
// a small static art panel (the effect's glyph on its colour), the effect's
// name, then one slider field per adjustable value. The face says WHAT the
// effect is and HOW it is set — never what the picture looks like: the
// processed result shows on the picture the strip starts with
// (FxResultLayer), which is also where Save and the drag-out grip live.
// Showing the image here made every card a thumbnail too small to judge
// and left no room for type you could read.
//
// Everything is sized from the card's OWN width (u = 1% of it), not from
// the camera. The tile is world space, so a bigger card carries bigger
// type, the way a real playing card does, and zooming scales the face as
// one piece instead of re-flowing it.
//
// Controls stop pointer-down from reaching the tile, so dragging a slider
// never drags the card — which also skips the tile's undo checkpoint, so
// each control that edits takes its own. Anywhere else on the face moves
// the card.

import React, { useState } from 'react'
import type { FreeNodeData } from '../../store/freeNodeStore'
import { useFreeNodeStore } from '../../store/freeNodeStore'
import { useFxStore } from '../../store/fxStore'
import { isAuxKind, useAuxStore } from '../../utils/fx/aiEffects'
import { motionDrawAll, useClipMotion } from '../../utils/fx/clipMotion'
import { CARD_STRIP_PREFIX } from '../../utils/fx/cardStrips'
import { useUndoCoordinator } from '../../store/undoCoordinator'
import { EFFECTS, EFFECT_GROUPS, effectFamily, effectKindOf, effectParams, type EffectKind, type ParamDef } from '../../utils/fx/effects'
import { soloedElsewhere, toggleEffectOff, toggleEffectSolo } from '../../utils/fx/effectToggles'
import { startEffectDragOut } from '../../utils/fx/effectDragOut'
import { paramHelp } from '../../utils/fx/paramHelp'

const stop = (e: React.SyntheticEvent) => e.stopPropagation()

/** The loop strip a face's card is docked on: the tile's own, or (an effect
 *  CARD, utils/effectCards) the stand-in that holds its place there. */
function railOfFace(id: string, node: FreeNodeData, nodes: Record<string, FreeNodeData>): string | null {
  if (node.railDock) return node.railDock.railId
  if (!id.startsWith(CARD_STRIP_PREFIX)) return null
  const gid = id.slice(CARD_STRIP_PREFIX.length)
  for (const n of Object.values(nodes)) if (n.cardRef === gid && n.railDock) return n.railDock.railId
  return null
}

/** A drawing card (Depth, Segment, an outline, a hatch, a look) on a loop
 *  strip whose subject is a clip (a video or GIF): draw the whole clip once,
 *  in the background, and keep it (utils/fx/clipMotion "Draw all" for that
 *  strip). Lit once every frame is drawn with the strip as it is; a ring
 *  fills while it draws. */
const ClipDrawChip: React.FC<{ id: string; node: FreeNodeData; kind: EffectKind; u: number }> = ({ id, node, kind, u }) => {
  const railId = useFreeNodeStore(s => (isAuxKind(kind) ? railOfFace(id, node, s.nodes) : null))
  const key = railId ? `rail:${railId}` : ''
  const m = useClipMotion(s => (key ? s.byKey[key] : undefined))
  if (!railId || !m) return null
  const len = Math.max(0, m.end - m.first)
  const all = len > 0 && m.drawn >= len
  const share = len ? m.drawn / len : 0
  return (
    <button
      type="button" data-fx-clip-draw={all ? 'done' : m.drawAll ? 'drawing' : 'off'}
      title={all ? 'The whole clip is drawn with this strip'
        : m.drawAll ? `Drawing the clip: ${m.drawn} of ${len} frames. Click to stop`
        : 'Draw this card over the whole clip, in the background, and keep it'}
      onPointerDown={e => { if (e.button === 0) e.stopPropagation() }}
      onDoubleClick={stop}
      onClick={e => { e.stopPropagation(); motionDrawAll(key, !m.drawAll) }}
      style={{ ...toggleStyle(u, all ? '#fff' : PILL_OFF, all ? '#14151c' : PILL_OFF_FG), position: 'relative', overflow: 'hidden' }}
    >
      {m.drawAll && !all && <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${share * 100}%`, background: 'rgba(255,255,255,0.45)', pointerEvents: 'none' }} />}
      <span style={{ position: 'relative', pointerEvents: 'none' }}>Clip</span>
    </button>
  )
}
const checkpoint = () => useUndoCoordinator.getState().checkpoint()

/** The ground every face is painted on. Each effect's colour is mixed into
 *  it, so the twelve kinds tell apart at a glance while staying flat and
 *  dark enough for white type. */
const FACE_GROUND = '#15161f'

/** The tallest face (five sliders) in u, art panel at its minimum. A card
 *  squashed by an old free resize — before cards were locked to 5:7 —
 *  takes u from its height instead, so its rows still fit. */
const FACE_HEIGHT_U = 128

/** A Segment card's rows (one size, in a box that scrolls) and its art
 *  panel (fixed, so the phrases get the rest of the face), in u. */
const SEG_ROW_U = 9
/** The state band under the art of a card that draws or reads a drawing, in u. */
const STATE_U = 9
/** The bar across the top: the kind's word and the card's buttons, in u. */
const BAR_U = 11
const SEG_ART_U = 14

/** The wheel over a box that has more than it shows scrolls the box; over
 *  one that shows everything it zooms the canvas, as anywhere on a card. */
const wheelScroll = (e: React.WheelEvent<HTMLElement>) => {
  if (e.currentTarget.scrollHeight > e.currentTarget.clientHeight + 1) e.stopPropagation()
}

/** The name picker's extra entry: not an effect, an action. */
const RESET_ALL = '__reset_all'

/** Slider rows and the name sit above the tile's edge-resize strips (z 19
 *  in FreeNode) — on a 5:7 card those strips would otherwise eat the ends
 *  of every row, where the lowest and highest values are. The corner grip
 *  (z 20, later in the DOM) still wins its own square, so the card stays
 *  resizable. */
const CONTROL_Z = 20

/** The card's buttons: words, on the kind's colour bar. The word never
 *  changes; lit or unlit says the state. */
const toggleStyle = (u: number, bg: string, fg: string): React.CSSProperties => ({
  height: 7.5 * u, padding: `0 ${2.4 * u}px`, borderRadius: 2.2 * u, border: 'none',
  background: bg, color: fg, fontSize: 5.4 * u, fontWeight: 700, lineHeight: 1, cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'inherit', flex: '0 0 auto',
})
const PILL_OFF = 'rgba(12,13,19,0.55)'
const PILL_OFF_FG = 'rgba(255,255,255,0.78)'

/** `hex` mixed into FACE_GROUND by `t` (0..1), as a flat rgb() colour. */
function mixIntoGround(hex: string, t: number): string {
  const a = parseInt(hex.slice(1), 16)
  const b = parseInt(FACE_GROUND.slice(1), 16)
  const ch = (shift: number) => Math.round(((a >> shift) & 0xff) * t + ((b >> shift) & 0xff) * (1 - t))
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`
}

/** Decimals the step itself carries — what a snapped value is rounded to,
 *  so 0.1 + 0.2 never lands as 0.30000000000000004. */
function stepPrecision(step: number): number {
  const s = String(step)
  const dot = s.indexOf('.')
  return dot < 0 ? 0 : s.length - dot - 1
}

/** How a value reads on the face: whole numbers for whole steps, otherwise
 *  as many decimals as the step has, at most two. */
/** A Segment card's rows for what it found (aiEffects subjects): each
 *  thing's scale — measured ("Auto") or fixed — and how partly it is in
 *  view (tools_scale/scale.py's VIEW: only part of it shows, so it is this
 *  many times bigger). Kept on the card as `scale:<name>` / `view:<name>`. */
function subjectRows(found: Record<string, number>): ParamDef[] {
  return Object.entries(found).flatMap(([name, measured]) => [
    {
      key: `scale:${name}`, label: `${name}: scale`, min: 0, max: 1, step: 0.05, default: 0,
      names: [`Auto ${measured.toFixed(2)}`, ...Array.from({ length: 20 }, (_, i) => ((i + 1) * 0.05).toFixed(2))],
    },
    { key: `view:${name}`, label: `${name}: partly in view`, min: 1, max: 3, step: 0.05, default: 1 },
  ])
}

function formatValue(p: ParamDef, v: number): string {
  if (p.names) return p.names[Math.round((v - p.min) / p.step)] ?? String(v)
  return v.toFixed(p.step >= 1 ? 0 : Math.min(2, stepPrecision(p.step)))
}

/** `v` on p's step grid, inside its range. */
function snapValue(p: ParamDef, v: number): number {
  const snapped = p.min + Math.round((v - p.min) / p.step) * p.step
  return Number(Math.min(p.max, Math.max(p.min, snapped)).toFixed(stepPrecision(p.step)))
}

/** The value under the pointer: the row's whole width is the range. Read
 *  from the rendered rect, so it is right under any camera — canvas zoom
 *  or a pinned card's frozen scale alike. */
function valueAtPointer(p: ParamDef, el: HTMLElement, clientX: number): number {
  const r = el.getBoundingClientRect()
  const f = r.width > 0 ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0
  return snapValue(p, p.min + f * (p.max - p.min))
}

export const EffectTileBody: React.FC<{
  node: FreeNodeData
  id: string
  /** Unused: the face scales with the card, not the camera. Optional so
   *  FreeNodeBody may keep passing it or stop. */
  dz?: number
  updateFreeNode: (id: string, patch: Partial<FreeNodeData>) => void
  /** Where the live values are read from, when the face is not a tile's —
   *  an effect CARD (utils/effectCards) keeps them on its card. */
  read?: () => { kind: EffectKind; stored: Record<string, number> | undefined; text?: string; off?: boolean; solo?: boolean } | null
}> = ({ node, id, updateFreeNode, read }) => {
  const kind = effectKindOf(node)
  const def = EFFECTS[kind]
  const fam = effectFamily(kind)
  const params = effectParams(kind, node.effect?.params)
  const stripKey = useFxStore(s => s.byNode[id])
  const strip = useFxStore(s => (stripKey ? s.strips[stripKey] : undefined))
  /** "Computing depth…", or why a model / tool result is missing. */
  const auxNote = useAuxStore(s => s.byStep[id] ?? '')
  /** The worker is drawing for this card, or about to (a lit dot on the face). */
  const busy = useAuxStore(s => s.busy[id])
  const drawing = !!busy
  const tone = useAuxStore(s => s.tone[id] ?? '')
  /** A drawing card on a strip whose clip (a video or GIF) has been played,
   *  stepped or drawn: a change to it is drawn again on every frame, not
   *  on one picture. Its note line says so while it has nothing else to
   *  say. (The mix cards and Combine only re-lay what is drawn.) */
  const redraws = isAuxKind(kind) && kind !== 'linemix' && kind !== 'shademix' && kind !== 'combine'
  const clipRail = useFreeNodeStore(s => (redraws ? railOfFace(id, node, s.nodes) : null))
  const clipFrames = useClipMotion(s => {
    const m = clipRail ? s.byKey[`rail:${clipRail}`] : undefined
    return m?.engaged ? Math.max(0, m.end - m.first) : 0
  })
  const clipNote = clipFrames > 1 ? `Each change redraws the clip: ${clipFrames} frames` : ''
  const note = auxNote || clipNote
  /** A Segment card: what it found and how big each is on screen. */
  const found = useAuxStore(s => (kind === 'segment' ? s.subjects[id] : undefined))
  const rows: ParamDef[] = found ? [...def.params, ...subjectRows(found)] : def.params
  const valueOf = (p: ParamDef) => params[p.key] ?? node.effect?.params?.[p.key] ?? p.default
  /** The row being dragged — lit while the pointer holds it. */
  const [dragKey, setDragKey] = useState<string | null>(null)
  /** Keyboard focus on the (invisible) effect picker — underlines the name. */
  const [kindFocus, setKindFocus] = useState(false)
  /** The row under the pointer — shows its ↺ when the value is off default. */
  const [hoverKey, setHoverKey] = useState<string | null>(null)

  // Edits read the node fresh: a slider drag writes many times between two
  // renders, and a stale closure would drop whatever landed in between.
  const paramsNow = () => {
    if (read) return read()
    const n = useFreeNodeStore.getState().nodes[id]
    return n ? { kind: effectKindOf(n), stored: n.effect?.params, text: n.effect?.text, off: n.effect?.off, solo: n.effect?.solo } : null
  }
  /** The switches ride along with every edit (effectToggles). */
  const flags = (cur: { off?: boolean; solo?: boolean }) => ({ off: cur.off, solo: cur.solo })
  const setParam = (key: string, v: number) => {
    const cur = paramsNow()
    // Skip no-op writes: the pointer moving inside one step would otherwise
    // republish the strip (its items carry the params) on every frame.
    if (!cur || effectParams(cur.kind, cur.stored)[key] === v) return
    updateFreeNode(id, { effect: { kind: cur.kind, params: { ...cur.stored, [key]: v }, text: cur.text, ...flags(cur) } })
  }
  // Reset drops the override rather than writing the default, so the value
  // follows the effect's default if that is ever retuned. One undo step,
  // and none at all when there is nothing to reset.
  const resetParam = (key: string) => {
    const cur = paramsNow()
    if (!cur?.stored || !(key in cur.stored)) return
    checkpoint()
    const rest = { ...cur.stored }
    delete rest[key]
    updateFreeNode(id, { effect: { kind: cur.kind, params: rest, text: cur.text, ...flags(cur) } })
  }
  /** Every value back to the effect's default, as one undo step. */
  const resetAll = () => {
    const cur = paramsNow()
    if (!cur?.stored || Object.keys(cur.stored).length === 0) return
    checkpoint()
    updateFreeNode(id, { effect: { kind: cur.kind, params: {}, text: cur.text, ...flags(cur) } })
  }
  /** Segment's phrases. Typed locally and written on leaving the box:
   *  every write re-runs the strip, and a model run per keystroke would
   *  queue up behind each other. */
  const storedPhrases = node.effect?.text ?? ''
  const [phrases, setPhrases] = useState(storedPhrases)
  // An undo or another view changing the stored text replaces what is typed.
  const [seenPhrases, setSeenPhrases] = useState(storedPhrases)
  if (seenPhrases !== storedPhrases) { setSeenPhrases(storedPhrases); setPhrases(storedPhrases) }
  const commitPhrases = () => {
    const cur = paramsNow()
    if (!cur || (cur.text ?? '') === phrases) return
    checkpoint()
    updateFreeNode(id, { effect: { kind: cur.kind, params: cur.stored ?? {}, text: phrases, ...flags(cur) } })
  }
  /** Anything moved off its default — what Reset all would undo. */
  const anyChanged = def.params.some(p => params[p.key] !== p.default)
  const setKind = (k: EffectKind) => {
    if ((k as string) === RESET_ALL) { resetAll(); return }
    checkpoint()
    const cur = paramsNow()
    updateFreeNode(id, { effect: { kind: k, params: {}, ...(cur ? flags(cur) : {}) }, label: EFFECTS[k].label })
  }

  // u = 1% of the card's width, in canvas units (= CSS px: world space).
  const u = Math.min(node.width / 100, node.height / FACE_HEIGHT_U)
  const shadow = `0 ${0.4 * u}px ${1.2 * u}px rgba(0,0,0,0.75)`
  // Up to five sliders sit at full size under the art. More (the film
  // looks' dials) and the rows close up and the art gives way, so every
  // one fits the card as it comes, with nothing to scroll or resize.
  const n = rows.length
  // A Segment card is the one face that grows: two rows for every thing it
  // finds, and a box of phrases as long as is typed. Its rows keep one
  // size in a box five rows tall that scrolls, and the phrases take what
  // is left under it and scroll too, so nothing is pushed off the card
  // and nothing on the face moves as rows are added.
  const seg = kind === 'segment'
  const rowH = seg ? SEG_ROW_U : n > 5 ? Math.max(5.5, ((def.needs ? 88 : 90) - (n - 1)) / n) : 14
  /** A card with many dials and a state band: the band stands where the
   *  sliver of art was, so every dial still fits the face. */
  const noArt = !!def.needs && n > 5 && !seg
  const rowGap = seg || n > 5 ? 1 : 2
  const rowFont = n > 5 || seg ? Math.min(8.5, rowH * 0.74) : 8.5

  // A strip with no picture processes nothing, which reads the same as no
  // strip at all — so it gets the same hint, and its "no picture" error
  // would only repeat it. Not on a loop strip (utils/rail): there the card
  // takes its pictures from the strip's columns, and is never pushed.
  const hasPicture = !!strip?.items.some(it => it.kind === 'source')
  // Switched off, or muted by another effect's solo: the card dims.
  const off = !!node.effect?.off
  const solo = !!node.effect?.solo
  // Read on every render the strip or the rail changes; cheap.
  useFxStore(s => s.strips)
  useFreeNodeStore(s => s.nodes)
  const muted = !solo && soloedElsewhere(id)
  const hint = hasPicture || node.railDock ? null : 'Push against a picture'
  const error = hasPicture ? strip?.result?.error ?? null : null

  return (
    <div style={{
      flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
      padding: `0 ${4 * u}px ${4 * u}px`, overflow: 'hidden', lineHeight: 1.2,
      background: mixIntoGround(def.color, 0.16), color: '#fff',
      position: 'relative',
    }}>
      {/* ── On/off and solo, top-LEFT of the card (an effect card's own
              pen and drag-out grip hold its top-right). Off: skipped in its
              chain; solo: the only effect its chain runs (one per chain) —
              and switched off while soloed, nothing runs. The face dims
              when this effect is not running. ── */}
      {(off || muted) && (
        <div style={{ position: 'absolute', inset: 0, zIndex: CONTROL_Z - 1, background: 'rgba(10,11,18,0.55)', pointerEvents: 'none' }} />
      )}
      <div data-fx-family={fam.id} title={`${fam.word}: ${fam.does}. ${fam.speed}`} style={{
        position: 'relative', zIndex: CONTROL_Z + 1, flex: `0 0 ${BAR_U * u}px`, margin: `0 ${-4 * u}px ${2 * u}px`, padding: `0 ${3 * u}px`,
        background: fam.color, color: '#14151c', display: 'flex', alignItems: 'center', gap: 1.4 * u,
      }}>
        <span style={{ fontSize: 7 * u, fontWeight: 800, letterSpacing: 0.6 * u, flex: '1 1 auto', minWidth: 0, whiteSpace: 'nowrap' }}>{fam.word}</span>
        <button
          type="button" data-fx-onoff={off ? 'off' : 'on'}
          title={off ? 'Switched off. Click to switch on' : 'Switch this card off'}
          onPointerDown={e => { if (e.button === 0) e.stopPropagation() }}
          onDoubleClick={stop}
          onClick={e => { e.stopPropagation(); toggleEffectOff(id) }}
          style={toggleStyle(u, off ? PILL_OFF : '#fff', off ? PILL_OFF_FG : '#14151c')}
        >On</button>
        <button
          type="button" data-fx-solo={solo ? 'on' : 'off'}
          title={solo ? 'Soloed. Click to clear' : 'Solo: only this card runs'}
          onPointerDown={e => { if (e.button === 0) e.stopPropagation() }}
          onDoubleClick={stop}
          onClick={e => { e.stopPropagation(); toggleEffectSolo(id) }}
          style={toggleStyle(u, solo ? '#fff' : PILL_OFF, solo ? '#14151c' : PILL_OFF_FG)}
        >Solo</button>
        {/* Drag out a copy: into a row, under a card as its input, onto
            another strip or a card (utils/fx/effectDragOut). */}
        <button
          type="button" data-fx-drag-out
          title="Drag from here to pull out a copy of this card"
          onPointerDown={e => startEffectDragOut(e, id)}
          onClick={stop}
          onDoubleClick={stop}
          style={{ ...toggleStyle(u, PILL_OFF, PILL_OFF_FG), cursor: 'grab' }}
        >Copy</button>
        <ClipDrawChip id={id} node={node} kind={kind} u={u} />
      </div>
      {/* ── Art: the glyph on a flat tint. Static on purpose — the result
              is on the picture. Takes whatever height the rows leave. ── */}
      {!noArt && <div style={{
        flex: seg ? `0 0 ${SEG_ART_U * u}px` : '1 1 0', minHeight: seg ? 0 : (n > 5 ? 6 : 16) * u, position: 'relative', overflow: 'hidden',
        borderRadius: 5 * u, background: mixIntoGround(def.color, 0.3),
        border: `${0.4 * u}px solid rgba(255,255,255,0.07)`,
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: u,
        // A size container, so the glyph can shrink to the panel (cqh)
        // when five sliders leave it short.
        containerType: 'size',
      }}>
        {/* Drawing: the card's colour rises up the panel, over and over,
            until the drawing lands. Lies under the glyph and moves nothing. */}
        {busy === 'drawing' && !off && (
          <div data-fx-rise style={{
            position: 'absolute', left: 0, right: 0, bottom: 0, height: '100%', transformOrigin: 'bottom',
            background: `linear-gradient(${def.color}, ${def.color}99)`, animation: 'fx-rise 1.6s ease-in-out infinite', pointerEvents: 'none',
          }} />
        )}
        <div style={{
          position: 'relative', opacity: busy === 'waiting' ? 0.35 : 1,
          fontSize: `min(${30 * u}px, ${hint ? `calc((100cqh - ${8.5 * u}px) * 0.85)` : '85cqh'})`,
          lineHeight: 1, color: busy === 'drawing' ? '#fff' : def.color, textShadow: shadow,
        }}>{def.glyph}</div>
        {hint && (
          <div style={{
            fontSize: 6 * u, opacity: 0.75, maxWidth: '100%', padding: `0 ${2 * u}px`,
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textShadow: shadow,
          }}>{hint}</div>
        )}
        {/* Top-LEFT: a collapsed deck's count badge owns the face's top-right
            corner (FreeNode), and there it covered both marks — the ⚠'s
            tooltip, the only place the strip error reads on the card,
            included. The ⚠ comes first so it holds the corner: "…" blinks
            on and off with every re-run, and would shove it sideways while
            it is being hovered. Just right of the on/off, solo and ↑ buttons.
            CONTROL_Z lifts the marks over the nw resize corner the way it
            lifts the rows. */}
        {(strip?.running || error || drawing) && (
          <div style={{ position: 'absolute', zIndex: CONTROL_Z, top: 1.5 * u, left: 2 * u, display: 'flex', gap: 1.5 * u, fontSize: 7 * u, lineHeight: 1 }}>
            {/* VS15 keeps the warning sign a text glyph, not an emoji. */}
            {error && <span title={error} style={{ color: '#ff9b9b', textShadow: shadow }}>{'⚠︎'}</span>}
            {/* Lies over the art, so it coming and going moves nothing. */}
            {drawing && <span data-fx-drawing title="Drawing…" style={{
              width: 3.2 * u, height: 3.2 * u, borderRadius: '50%', background: 'rgb(255, 184, 48)', alignSelf: 'flex-start',
              boxShadow: `0 0 ${2 * u}px rgba(255, 184, 48, 0.8)`, animation: 'new-card-pulse 1.1s ease-in-out infinite',
            }} />}
            {strip?.running && <span title="Working…" style={{ opacity: 0.7 }}>…</span>}
          </div>
        )}
      </div>}

      {/* ── State, in words, on every card that draws or reads a drawing.
              Always there and one size, so a change of state moves nothing. ── */}
      {def.needs && (() => {
        const st = off || muted ? { word: off ? 'Switched off' : 'Muted by a solo', bg: 'rgba(255,255,255,0.08)', fg: 'rgba(255,255,255,0.6)' }
          : !hasPicture && !node.railDock ? { word: 'No picture yet', bg: 'rgba(255,255,255,0.08)', fg: 'rgba(255,255,255,0.6)' }
          : busy === 'drawing' ? { word: 'Drawing…', bg: def.color, fg: '#14151c' }
          : busy === 'waiting' ? { word: 'Waiting its turn', bg: 'rgba(255,255,255,0.14)', fg: 'rgba(255,255,255,0.8)' }
          : tone === 'error' || error ? { word: 'Could not draw', bg: '#b3262d', fg: '#fff' }
          : tone === 'need' ? { word: 'Needs a card', bg: 'rgb(255, 184, 48)', fg: '#1a1404' }
          : { word: '✓ Ready', bg: 'rgba(120,220,140,0.22)', fg: 'rgb(150,235,170)' }
        return (
          <div data-fx-state={st.word} title={note || error || undefined} style={{
            flex: `0 0 ${STATE_U * u}px`, marginTop: noArt ? 0 : u, borderRadius: 2.5 * u, color: st.fg, position: 'relative',
            background: st.word === 'Drawing…' ? 'rgba(255,255,255,0.14)' : st.bg,
            display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 6.5 * u, fontWeight: 700, letterSpacing: 0.3 * u,
            whiteSpace: 'nowrap', overflow: 'hidden',
          }}>
            {/* Drawing: the band fills from the left, over and over. */}
            {st.word === 'Drawing…' && <div style={{ position: 'absolute', inset: 0, transformOrigin: 'left', background: st.bg, animation: 'fx-fill 1.6s ease-in-out infinite' }} />}
            <span style={{ position: 'relative' }}>{st.word}</span>
          </div>
        )
      })()}

      {/* ── Name: a title that is a native picker. The select is laid
              invisibly over the visible name — a visible select sizes
              itself to its WIDEST option, which would push the name off
              centre, and its popup keeps a fixed readable type size
              instead of scaling with the card. ── */}
      <div
        onPointerDown={e => { if (e.button === 0) e.stopPropagation() }}
        onDoubleClick={stop}
        title="Change the effect"
        style={{
          position: 'relative', zIndex: CONTROL_Z, alignSelf: 'center', maxWidth: '100%',
          marginTop: 3 * u, flex: '0 0 auto', display: 'flex', alignItems: 'baseline', gap: 1.5 * u,
          textDecoration: kindFocus ? 'underline' : undefined,
        }}
      >
        <span style={{
          fontSize: 11 * u, fontWeight: 600, lineHeight: 1.15, textShadow: shadow,
          minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>{def.label}</span>
        <span style={{ fontSize: 5.5 * u, opacity: 0.7, flex: '0 0 auto' }}>▾</span>
        <select
          aria-label="Effect"
          value={kind}
          onChange={e => setKind(e.target.value as EffectKind)}
          onFocus={e => setKindFocus(e.currentTarget.matches(':focus-visible'))}
          onBlur={() => setKindFocus(false)}
          style={{
            position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0,
            cursor: 'pointer', fontSize: 13, colorScheme: 'dark',
            // The app's reset makes a select take the card's white text on
            // a see-through ground, which the open list paints as white on
            // white. Say both colours outright so the list is dark.
            backgroundColor: '#1c1c20', color: '#e6e6ea',
          }}
        >
          {/* By what they are, as the Effects palette lists them. */}
          {EFFECT_GROUPS.map(g => (
            <optgroup key={g.id} label={g.title}>
              {g.kinds.map(k => <option key={k} value={k}>{EFFECTS[k].glyph}  {EFFECTS[k].label}{EFFECTS[k].blend ? ' (mixes next picture)' : ''}</option>)}
            </optgroup>
          ))}
          {/* An action, not an effect: picking it resets every value and
              leaves the effect as it was. Here rather than on the face, so
              the face never grows or shrinks a row. */}
          <option disabled value="">──────────</option>
          <option value={RESET_ALL} disabled={!anyChanged}>↺  Reset all settings</option>
        </select>
      </div>
      {def.blend && (
        <div style={{
          fontSize: 5.5 * u, opacity: 0.7, textAlign: 'center', marginTop: 0.5 * u, flex: '0 0 auto',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textShadow: shadow,
        }}>Mixes in the next picture</div>
      )}
      {/* Its line is always there on a card that can have one, so the
          note coming and going ("Computing hatching…") shifts nothing. */}
      {def.needs && (
        <div data-fx-note title={note === clipNote && note ? `${note}. Colour, glow and the mix cards stay quick` : note} style={{
          fontSize: 6 * u, opacity: 0.9, textAlign: 'center', marginTop: 0.5 * u, flex: '0 0 auto',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textShadow: shadow,
          // The clip warning in the drawing dot's amber, so it reads as one.
          color: tone === 'error' ? '#ff9b9b' : tone === 'need' || (!auxNote && clipNote) ? 'rgb(255, 200, 96)' : undefined,
        }}>{note || '\u00a0'}</div>
      )}

      {/* ── Values: each row IS its slider. The fill shows the value; press
              anywhere to jump there and drag to follow; double-click for the
              default (the faint tick); arrow keys step it. ── */}
      <div
        className={seg ? 'fx-scroll' : undefined}
        data-fx-rows
        onWheel={seg ? wheelScroll : undefined}
        // The scroll bar is the box's own: a press on it is not a card drag.
        onPointerDown={seg ? e => { if (e.button === 0 && e.target === e.currentTarget) e.stopPropagation() } : undefined}
        style={{
          marginTop: (n > 5 || seg ? 2 : 3) * u, flex: '0 0 auto', display: 'flex', flexDirection: 'column', gap: rowGap * u,
          ...(seg ? {
            position: 'relative', zIndex: CONTROL_Z, height: (5 * SEG_ROW_U + 4) * u,
            overflowY: 'auto', overflowX: 'hidden', scrollbarGutter: 'stable', ['--fx-sb' as string]: `${2.2 * u}px`,
          } : null),
        }}
      >
        {rows.map(p => {
          const v = valueOf(p)
          const span = p.max - p.min
          const frac = span > 0 ? (v - p.min) / span : 0
          const defFrac = span > 0 ? (p.default - p.min) / span : 0
          return (
            <div
              key={p.key}
              role="slider"
              tabIndex={0}
              aria-label={p.label}
              aria-valuemin={p.min}
              aria-valuemax={p.max}
              aria-valuenow={v}
              aria-valuetext={formatValue(p, v)}
              // What the value means and what moving it does (paramHelp).
              title={(() => { const h = paramHelp(kind, p.key); return h ? `${p.label}: ${h}` : p.label })()}
              onPointerEnter={() => setHoverKey(p.key)}
              onPointerLeave={() => setHoverKey(k => (k === p.key ? null : k))}
              onPointerDown={e => {
                // Other buttons fall through: a middle-drag over a row still
                // pans the canvas, as it does anywhere else on the tile.
                if (e.button !== 0) return
                e.stopPropagation()
                // Alt+click resets it, and only that: the press never moves
                // the value first, so the reset is the one undo step.
                if (e.altKey) { e.preventDefault(); resetParam(p.key); return }
                // One checkpoint per press, not per tick.
                checkpoint()
                e.currentTarget.setPointerCapture(e.pointerId)
                setDragKey(p.key)
                setParam(p.key, valueAtPointer(p, e.currentTarget, e.clientX))
              }}
              onPointerMove={e => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                setParam(p.key, valueAtPointer(p, e.currentTarget, e.clientX))
              }}
              onPointerUp={e => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
              }}
              onLostPointerCapture={() => setDragKey(null)}
              // Not a reset: the first click of a double-click has already
              // moved the value. Only kept from reaching the tile.
              onDoubleClick={stop}
              onKeyDown={e => {
                const cur = paramsNow()
                if (!cur) return
                const was = effectParams(cur.kind, cur.stored)[p.key] ?? cur.stored?.[p.key] ?? p.default
                const by = p.step * (e.shiftKey ? 10 : 1)
                const next =
                  e.key === 'ArrowRight' || e.key === 'ArrowUp' ? was + by
                  : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? was - by
                  : e.key === 'Home' ? p.min
                  : e.key === 'End' ? p.max
                  : null
                if (next === null) return
                e.preventDefault(); e.stopPropagation()
                // One checkpoint per keypress; a held key's repeats ride on it.
                if (!e.repeat) checkpoint()
                setParam(p.key, snapValue(p, next))
              }}
              style={{
                position: 'relative', zIndex: CONTROL_Z, flex: '0 0 auto',
                height: rowH * u, borderRadius: Math.min(3.5, rowH / 4) * u, overflow: 'hidden',
                background: 'rgba(0,0,0,0.32)',
                // An outline, not an inset shadow: the fill would paint over
                // a shadow. Unset, the keyboard focus ring shows instead.
                ...(dragKey === p.key ? { outline: `${0.5 * u}px solid ${def.color}`, outlineOffset: -0.5 * u } : null),
                display: 'flex', alignItems: 'center', padding: `0 ${3.5 * u}px`,
                fontSize: rowFont * u, textShadow: shadow,
                cursor: 'ew-resize', touchAction: 'none',
              }}
            >
              <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${frac * 100}%`, background: 'rgba(255,255,255,0.2)', pointerEvents: 'none' }} />
              {/* The default: a faint tick, so where "reset" goes is always
                  in sight. */}
              <div style={{ position: 'absolute', top: '18%', bottom: '18%', left: `${defFrac * 100}%`, width: 0.6 * u, marginLeft: -0.3 * u, background: 'rgba(255,255,255,0.42)', borderRadius: 0.3 * u, pointerEvents: 'none' }} />
              <span style={{ position: 'relative', flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.92 }}>{p.label}</span>
              <span style={{ position: 'relative', flex: '0 0 auto', marginLeft: 2 * u, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{formatValue(p, v)}</span>
              {/* ↺ in a slot that is always there, so showing it on hover
                  moves nothing. Only when the value is off its default.
                  Its own press: the slider underneath never sees it. */}
              {(() => {
                const show = hoverKey === p.key && v !== p.default
                return (
                  <span
                    data-effect-reset={p.key}
                    role="button"
                    aria-label={`Reset ${p.label}`}
                    title={`Reset to ${formatValue(p, p.default)}`}
                    onPointerDown={e => {
                      if (e.button !== 0) return
                      e.stopPropagation(); e.preventDefault()
                      if (show) resetParam(p.key)
                    }}
                    onDoubleClick={stop}
                    style={{
                      position: 'relative', flex: '0 0 auto', width: 7 * u, marginLeft: 1.5 * u, marginRight: -1.5 * u,
                      textAlign: 'center', fontSize: rowFont * u, lineHeight: 1, fontWeight: 700,
                      opacity: show ? 0.9 : 0, cursor: show ? 'pointer' : 'ew-resize',
                      pointerEvents: show ? 'auto' : 'none', transition: 'opacity 120ms',
                    }}
                  >↺</span>
                )
              })()}
            </div>
          )
        })}
      </div>
      {kind === 'segment' && (
        <textarea
          value={phrases}
          placeholder={'One thing per line:\nperson\nhat: hat, cap'}
          title="What to find, one per line — name: phrase, phrase. Applied when you click away (or Ctrl+Enter)."
          spellCheck={false}
          onChange={e => setPhrases(e.target.value)}
          onBlur={commitPhrases}
          onKeyDown={e => {
            e.stopPropagation()
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commitPhrases() }
          }}
          onPointerDown={e => e.stopPropagation()}
          onDoubleClick={stop}
          onWheel={wheelScroll}
          className="fx-scroll"
          style={{
            // What is left of the face, never more: long text scrolls in
            // the box instead of pushing it off the bottom of the card.
            position: 'relative', zIndex: CONTROL_Z, marginTop: 3 * u, flex: '1 1 0', minHeight: 0,
            resize: 'none', boxSizing: 'border-box', width: '100%', overflowY: 'auto',
            background: 'rgba(0,0,0,0.32)', color: 'inherit', border: 'none', borderRadius: 3.5 * u,
            padding: `${2.5 * u}px ${3.5 * u}px`, fontSize: 7.5 * u, fontFamily: 'inherit', lineHeight: 1.3, outline: 'none',
            ['--fx-sb' as string]: `${2.2 * u}px`,
          }}
        />
      )}
    </div>
  )
}
