import React from 'react'
import { addChatBox, closeChatBox, moveChatBox, newChat, sendChat, sendToBot, shapeChatBox, showAgent, stopChat, talkKey, useAgentChat, type ChatBox } from '../../utils/agentChat'
import { loadBots, useKreaBots, type BotStatus, type KreaBot } from '../../utils/kreaBots'

// How a box looks and where the boxes sit: all of it is here, so it is easy
// to change (Brian decides both). A box starts at one plain size and nothing
// in it moves or resizes as the talk goes on; its size is the artist's
// (Brian 2026-11-18: "needs to be sizeable"): an edge or corner dragged
// reshapes it, Shift + a corner scales the whole box, as panels do. Until a
// box is dragged or sized it sits in a row along the bottom, from the right.
const BOX = { right: 46, bottom: 54, width: 360, height: 480, gap: 12, minW: 330, minH: 220, minScale: 0.5, maxScale: 3, grip: 6, corner: 12 }
// The agents list (Brian 2026-12-03): a strip joined to the box's left side,
// outside its own width, so the box and everything in it stay as they were.
const SIDE = 138

/** The eight places a box is sized from: which of its sides each moves. */
const GRIPS: { l?: boolean; r?: boolean; t?: boolean; b?: boolean; cursor: string }[] = [
  { t: true, cursor: 'ns-resize' }, { b: true, cursor: 'ns-resize' }, { l: true, cursor: 'ew-resize' }, { r: true, cursor: 'ew-resize' },
  { l: true, t: true, cursor: 'nwse-resize' }, { r: true, b: true, cursor: 'nwse-resize' }, { r: true, t: true, cursor: 'nesw-resize' }, { l: true, b: true, cursor: 'nesw-resize' },
]
const ACCENT = '#d97757'
const NO_LINES: never[] = []
let askedForBots = false

const bubble = (who: string): React.CSSProperties => who === 'me'
  ? { alignSelf: 'flex-end', background: 'rgba(120,170,255,0.2)', border: '1px solid rgba(120,170,255,0.3)', color: '#fff' }
  : who === 'error'
    ? { alignSelf: 'flex-start', background: 'rgba(255,90,90,0.14)', border: '1px solid rgba(255,90,90,0.35)', color: '#ffc9c9' }
    : { alignSelf: 'flex-start', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.08)', color: 'rgba(255,255,255,0.92)' }

/** Claude's words with **bold** shown as bold; everything else as written. */
const words = (text: string): React.ReactNode =>
  text.split(/(\*\*[^*\n]+\*\*)/g).map((part, i) =>
    /^\*\*[^*\n]+\*\*$/.test(part) ? <b key={i}>{part.slice(2, -2)}</b> : part)

const small: React.CSSProperties = {
  background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)', color: 'rgba(255,255,255,0.8)',
  borderRadius: 6, fontSize: 11, padding: '3px 8px', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
}

/** What each state's dot looks like, and its words on hover. The dot is
 *  always there at one size: only its colour says the state. */
const STATUS: Record<BotStatus, { color: string; words: string }> = {
  idle: { color: 'rgba(255,255,255,0.22)', words: 'idle' },
  working: { color: '#f5b942', words: 'working' },
  needs_input: { color: '#6aa8ff', words: 'needs your answer' },
  done: { color: '#5fd08a', words: 'done' },
  failed: { color: '#ff6b6b', words: 'failed' },
}

/** A bot's small face, drawn from its look: its colour, a body shape picked
 *  by its seed, and eyes after the kind it has. */
const BotFace: React.FC<{ bot: KreaBot }> = ({ bot }) => {
  const seed = bot.look.seed ?? 0
  const r = [5, 7, 9, 4][seed % 4]
  const dark = (() => { const n = parseInt(bot.color.slice(1), 16); return (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) > 150 })()
  const eye = dark ? '#16171c' : '#fff'
  const kind = bot.look.eyes ?? ''
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" style={{ flexShrink: 0, display: 'block' }}>
      <rect x="1" y="1" width="16" height="16" rx={r} fill={bot.color} stroke="rgba(255,255,255,0.35)" strokeWidth="1" />
      {kind === 'cyclops' ? <circle cx="9" cy="8.5" r="2.4" fill={eye} />
        : kind === 'visor' ? <rect x="4" y="7" width="10" height="3" rx="1.5" fill={eye} />
        : kind === 'sleepy' || kind === 'smiles' || kind === 'stitches' ? <path d="M4.6 8.6 h3 M10.4 8.6 h3" stroke={eye} strokeWidth="1.5" strokeLinecap="round" />
        : kind === 'pixels' || kind === 'dotmatrix' || kind === 'patches' ? <><rect x="5" y="7" width="2.6" height="2.6" fill={eye} /><rect x="10.4" y="7" width="2.6" height="2.6" fill={eye} /></>
        : <><circle cx="6.3" cy="8.4" r={kind === 'googly' || kind === 'floating' ? 1.9 : 1.4} fill={eye} /><circle cx="11.7" cy="8.4" r={kind === 'googly' || kind === 'floating' ? 1.9 : 1.4} fill={eye} /></>}
      {kind === 'glow' && <><circle cx="6.3" cy="8.4" r="2.6" fill={eye} opacity="0.3" /><circle cx="11.7" cy="8.4" r="2.6" fill={eye} opacity="0.3" /></>}
    </svg>
  )
}

const rowStyle = (on: boolean): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: 6, height: 28, padding: '0 6px', borderRadius: 6, cursor: 'pointer', flexShrink: 0,
  border: 'none', width: '100%', textAlign: 'left', color: '#fff', fontSize: 12, fontFamily: 'inherit',
  background: on ? 'rgba(255,255,255,0.13)' : 'transparent',
})
const dot = (st: BotStatus): React.CSSProperties => ({ width: 7, height: 7, borderRadius: 4, background: STATUS[st].color, flexShrink: 0 })
const heading: React.CSSProperties = { fontSize: 9, letterSpacing: 0.8, color: 'rgba(255,255,255,0.4)', padding: '7px 6px 3px', flexShrink: 0 }

/** The agents a box can talk to: Claude, then the Krea bots, the artist's
 *  own first. Picking one turns the box to that agent's conversation. */
const Agents: React.FC<{ box: ChatBox; shown: string }> = ({ box, shown }) => {
  const bots = useKreaBots(s => s.bots)
  const status = useKreaBots(s => s.status)
  const loading = useKreaBots(s => s.loading)
  const error = useKreaBots(s => s.error)
  const claudeBusy = useAgentChat(s => !!s.busy[box.id])
  const row = (b: KreaBot) => {
    const st = status[b.id] ?? 'idle'
    return (
      <button key={b.id} data-agent-row={b.id} style={rowStyle(shown === b.id)} onClick={() => showAgent(box.id, b.id)}
        title={`${b.name} · ${STATUS[st].words}\n${b.role}${b.persona && b.persona !== b.role ? `\n${b.persona}` : ''}${b.isOwner ? '' : `\nShared by ${b.ownerName || 'the workspace'}`}`}>
        <BotFace bot={b} />
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</span>
        <span style={dot(st)} />
      </button>
    )
  }
  const mine = bots.filter(b => b.isOwner), shared = bots.filter(b => !b.isOwner)
  return (
    <div data-agent-list style={{
      position: 'absolute', right: '100%', top: 0, bottom: 0, width: SIDE, marginRight: -1, boxSizing: 'border-box',
      display: 'flex', flexDirection: 'column', background: 'rgba(16,17,22,0.97)', border: '1px solid rgba(255,255,255,0.14)',
      borderRadius: '12px 0 0 12px', boxShadow: '0 12px 40px rgba(0,0,0,0.55)', color: '#fff', overflow: 'hidden', userSelect: 'none',
    }}>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '6px 5px', display: 'flex', flexDirection: 'column', gap: 1 }}>
        <button data-agent-row="claude" style={rowStyle(!shown)} onClick={() => showAgent(box.id, '')} title={`Claude · ${claudeBusy ? 'working' : 'idle'}\nWorks on the canvas with you`}>
          <span style={{ width: 18, height: 18, borderRadius: 9, background: ACCENT, flexShrink: 0, boxSizing: 'border-box', border: '1px solid rgba(255,255,255,0.35)' }} />
          <span style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>Claude</span>
          <span style={dot(claudeBusy ? 'working' : 'idle')} />
        </button>
        {mine.length > 0 && <div style={heading}>YOUR KREA BOTS</div>}
        {mine.map(row)}
        {shared.length > 0 && <div style={heading}>SHARED KREA BOTS</div>}
        {shared.map(row)}
      </div>
      {/* One line of fixed height: the list asked for again, and how that went. */}
      <div style={{ height: 30, display: 'flex', alignItems: 'center', gap: 6, padding: '0 6px', borderTop: '1px solid rgba(255,255,255,0.08)', flexShrink: 0 }}>
        <button style={{ ...small, padding: '2px 7px', opacity: loading ? 0.35 : 1, cursor: loading ? 'default' : 'pointer' }} disabled={loading}
          title="Ask Krea for the list of bots again" aria-label="Refresh the list of Krea bots" onClick={() => void loadBots()}>↻</button>
        <span title={error || undefined} style={{ flex: 1, minWidth: 0, fontSize: 10.5, color: error && !loading ? '#ffb0b0' : 'rgba(255,255,255,0.45)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {loading ? 'Asking Krea…' : error ? error : bots.length ? `${bots.length} Krea bots` : 'No Krea bots yet'}
        </span>
      </div>
    </div>
  )
}

/** One chat box: its own lines, its own conversation with Claude, and one with each Krea bot talked to in it. */
const Box: React.FC<{ box: ChatBox; index: number; count: number }> = ({ box, index, count }) => {
  // Whose conversation is shown: a Krea bot's (when it is still on the list), else Claude's.
  const bot = useKreaBots(s => box.agent ? s.bots.find(b => b.id === box.agent) : undefined)
  const busy = useAgentChat(s => !!s.busy[talkKey(box.id, bot?.id)])
  const lines = bot ? box.talks?.[bot.id]?.lines ?? NO_LINES : box.lines
  const who = bot ? bot.name : 'Claude'
  // What is typed and not yet sent is kept apart for each agent.
  const [drafts, setDrafts] = React.useState<Record<string, string>>({})
  const draft = drafts[bot?.id ?? ''] ?? ''
  const setDraft = (v: string) => setDrafts(d => ({ ...d, [bot?.id ?? '']: v }))
  const listRef = React.useRef<HTMLDivElement>(null)
  // The newest line stays in view.
  React.useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight }, [lines, busy])

  const send = () => {
    if (!draft.trim() || busy) return
    if (bot) void sendToBot(box.id, bot.id, draft); else void sendChat(box.id, draft)
    setDraft('')
  }
  // Its place: where it was dragged to, or its turn in the row from the right.
  const place: React.CSSProperties = box.at
    ? { left: Math.max(SIDE, Math.min(window.innerWidth - 80, box.at.x)), top: Math.max(0, Math.min(window.innerHeight - 40, box.at.y)) }
    : { right: BOX.right + index * (BOX.width + SIDE + BOX.gap), bottom: BOX.bottom }
  // Dragged by its header; it follows the mouse, and stays where it is let go.
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return
    const el = e.currentTarget.parentElement!
    const r = el.getBoundingClientRect()
    const dx = e.clientX - r.left, dy = e.clientY - r.top
    const move = (ev: PointerEvent) => moveChatBox(box.id, { x: ev.clientX - dx, y: ev.clientY - dy })
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    e.preventDefault()
  }
  const w = box.size?.w ?? BOX.width, h = box.size?.h ?? BOX.height, k = box.scale ?? 1
  // Sized from an edge or corner: the sides not held stay where they are.
  // Shift on a corner (picked as the drag starts): the whole box scales.
  const shape = (g: typeof GRIPS[number]) => (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.parentElement!.getBoundingClientRect()
    const x0 = e.clientX, y0 = e.clientY
    const whole = e.shiftKey && (g.l || g.r) && (g.t || g.b)
    const move = (ev: PointerEvent) => {
      const dx = (g.r ? 1 : g.l ? -1 : 0) * (ev.clientX - x0), dy = (g.b ? 1 : g.t ? -1 : 0) * (ev.clientY - y0)
      let nw = w, nh = h, nk = k
      if (whole) nk = Math.max(BOX.minScale, Math.min(BOX.maxScale, k * Math.max(0.05, ((r.width + dx) / r.width + (r.height + dy) / r.height) / 2)))
      else { nw = Math.max(BOX.minW, w + dx / k); nh = Math.max(BOX.minH, h + dy / k) }
      shapeChatBox(box.id, {
        at: { x: g.l ? r.right - nw * nk : r.left, y: g.t ? r.bottom - nh * nk : r.top },
        size: { w: Math.round(nw), h: Math.round(nh) }, scale: Math.round(nk * 1000) / 1000,
      })
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    e.preventDefault(); e.stopPropagation()
  }
  return (
    <div
      data-agent-chat={box.id}
      // Typing and scrolling here are the box's own, not the canvas's.
      onKeyDown={e => e.stopPropagation()}
      onWheel={e => e.stopPropagation()}
      onPointerDown={e => e.stopPropagation()}
      style={{
        position: 'fixed', ...place, width: w, height: h, zIndex: 9000,
        ...(k !== 1 ? { transform: `scale(${k})`, transformOrigin: box.at ? '0 0' : '100% 100%' } : {}),
      }}
    >
      <Agents box={box} shown={bot?.id ?? ''} />
      {/* The box itself; the grips it is sized by lie over it, corners included. */}
      <div style={{
        width: '100%', height: '100%', display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
        background: 'rgba(20,21,27,0.97)', border: '1px solid rgba(255,255,255,0.14)', borderRadius: '0 12px 12px 0',
        boxShadow: '0 12px 40px rgba(0,0,0,0.55)', color: '#fff', fontSize: 13, overflow: 'hidden',
      }}>
      <div onPointerDown={drag} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 10px 9px 12px', borderBottom: '1px solid rgba(255,255,255,0.08)', flexShrink: 0, cursor: 'grab', userSelect: 'none' }}>
        <span style={{ width: 9, height: 9, borderRadius: 5, background: bot?.color ?? ACCENT, flexShrink: 0, boxSizing: 'border-box', border: bot ? '1px solid rgba(255,255,255,0.35)' : 'none' }} />
        <span style={{ fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={bot?.role}>{who}{count > 1 ? ` ${index + 1}` : ''}</span>
        <button style={small} title="Another chat box, with a history of its own" onClick={addChatBox}>New box</button>
        <button style={small} title={bot ? `Start a fresh conversation with ${who} in this box: a new chat at Krea` : 'Start a fresh conversation in this box: Claude will not remember this one'} onClick={() => newChat(box.id, bot?.id)}>New conversation</button>
        <button style={small} title={count > 1 ? 'Close this box: what was said in it goes' : 'Put the box away'} aria-label="Close" onClick={() => closeChatBox(box.id)}>✕</button>
      </div>
      <div ref={listRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 7 }}>
        {lines.length === 0 && (
          <div style={{ margin: 'auto', textAlign: 'center', color: 'rgba(255,255,255,0.45)', lineHeight: 1.5, padding: '0 18px' }}>
            {bot
              ? <>{bot.role}<br /><br />What you type here goes to {who} at Krea. Its work comes back as cards, filed behind the card it was made from. It spends Krea credits.</>
              : 'Ask Claude to work on the canvas with you. It can read your cards and decks, make new ones, and change what you ask it to.'}
          </div>
        )}
        {lines.map(l => l.who === 'did'
          ? <div key={l.id} style={{ alignSelf: 'flex-start', color: ACCENT, fontSize: 11.5, padding: '0 4px' }}>▸ {l.text}</div>
          : <div key={l.id} style={{ ...bubble(l.who), ...(l.who === 'bot' && bot ? { borderLeft: `3px solid ${bot.color}` } : {}), maxWidth: '88%', padding: '7px 10px', borderRadius: 10, lineHeight: 1.4, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>{l.who === 'claude' || l.who === 'bot' ? words(l.text) : l.text}</div>)}
      </div>
      {/* One line of fixed height, always there, so nothing shifts when Claude starts or stops. */}
      <div style={{ height: 20, padding: '0 14px', fontSize: 11.5, color: 'rgba(255,255,255,0.5)', flexShrink: 0 }}>{busy ? `${who} is working…` : ''}</div>
      <div style={{ display: 'flex', gap: 8, padding: '0 10px 10px', flexShrink: 0 }}>
        <textarea
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }}
          placeholder={`Say something to ${who}`}
          rows={2}
          style={{
            flex: 1, resize: 'none', height: 46, boxSizing: 'border-box', background: 'rgba(255,255,255,0.06)',
            border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, color: '#fff', padding: '6px 9px', fontSize: 13,
            fontFamily: 'inherit', outline: 'none',
          }}
        />
        {/* Send and Stop are two buttons side by side; each is lit only when it can be used. */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, width: 54 }}>
          <button
            onClick={send} disabled={busy || !draft.trim()}
            style={{ flex: 1, borderRadius: 6, border: 'none', fontSize: 12, fontWeight: 600, cursor: busy || !draft.trim() ? 'default' : 'pointer', background: ACCENT, color: '#fff', opacity: busy || !draft.trim() ? 0.35 : 1 }}
          >Send</button>
          <button
            onClick={() => stopChat(box.id, bot?.id)} disabled={!busy}
            style={{ flex: 1, borderRadius: 6, border: '1px solid rgba(255,255,255,0.2)', fontSize: 12, cursor: busy ? 'pointer' : 'default', background: 'transparent', color: '#fff', opacity: busy ? 1 : 0.35 }}
          >Stop</button>
        </div>
      </div>
      </div>
      {GRIPS.map((g, i) => {
        const corner = (g.l || g.r) && (g.t || g.b)
        const c = corner ? BOX.corner : BOX.grip
        return <div key={i} data-chat-grip onPointerDown={shape(g)} title={corner ? 'Drag to reshape · Shift + drag to scale the whole box' : undefined} style={{
          position: 'absolute', cursor: g.cursor, touchAction: 'none',
          ...(g.l ? { left: 0, width: c } : g.r ? { right: 0, width: c } : { left: BOX.corner, right: BOX.corner }),
          ...(g.t ? { top: 0, height: c } : g.b ? { bottom: 0, height: c } : { top: BOX.corner, bottom: BOX.corner }),
        }} />
      })}
    </div>
  )
}

/** The chat boxes (utils/agentChat): talk to Claude, who works on the canvas. */
export const AgentChat: React.FC = () => {
  const open = useAgentChat(s => s.open)
  const boxes = useAgentChat(s => s.boxes)
  // The first time the boxes are shown with no list of Krea bots kept, it is asked for.
  React.useEffect(() => {
    if (!open || askedForBots) return
    askedForBots = true
    if (!useKreaBots.getState().bots.length) void loadBots()
  }, [open])
  if (!open) return null
  return <>{boxes.map((b, i) => <Box key={b.id} box={b} index={i} count={boxes.length} />)}</>
}
