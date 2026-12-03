import React from 'react'
import { addChatBox, closeChatBox, moveChatBox, newChat, pinChatBox, pullOutAgent, sendChat, sendToBot, shapeChatBox, showAgent, stopChat, talkKey, useAgentChat, type ChatBox } from '../../utils/agentChat'
import { addGroup, botsByUse, GROUP_COLOR, loadBots, removeGroup, setRareOpen, useKreaBots, type BotStatus, type KreaBot } from '../../utils/kreaBots'
import { useCanvasStore } from '../../store/canvasStore'

// How a box looks and where the boxes sit: all of it is here, so it is easy
// to change (Brian decides both). A box starts at one plain size and nothing
// in it moves or resizes as the talk goes on; its size is the artist's
// (Brian 2026-11-18: "needs to be sizeable"): an edge or corner dragged
// reshapes it, Shift + a corner scales the whole box, as panels do. Until a
// box is dragged or sized it sits in a row along the bottom, from the right.
const BOX = { right: 46, bottom: 54, width: 360, height: 480, gap: 12, minW: 330, minH: 220, minScale: 0.5, maxScale: 3, grip: 6, corner: 12 }
// The agents list (Brian 2026-12-03): a strip joined to the box's left side,
// outside its own width, so the box and everything in it stay as they were.
const SIDE = 150

/** The eight places a box is sized from: which of its sides each moves. */
const GRIPS: { l?: boolean; r?: boolean; t?: boolean; b?: boolean; cursor: string }[] = [
  { t: true, cursor: 'ns-resize' }, { b: true, cursor: 'ns-resize' }, { l: true, cursor: 'ew-resize' }, { r: true, cursor: 'ew-resize' },
  { l: true, t: true, cursor: 'nwse-resize' }, { r: true, b: true, cursor: 'nwse-resize' }, { r: true, t: true, cursor: 'nesw-resize' }, { l: true, b: true, cursor: 'nesw-resize' },
]
const ACCENT = '#d97757'
const NO_LINES: never[] = []
const NO_PAN = { x: 0, y: 0 }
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

/** A group chat's small mark: three heads together. */
const GroupFace: React.FC = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" style={{ flexShrink: 0, display: 'block' }}>
    <rect x="1" y="1" width="16" height="16" rx="5" fill={GROUP_COLOR} stroke="rgba(255,255,255,0.35)" strokeWidth="1" />
    <circle cx="6" cy="10.5" r="2.2" fill="#fff" /><circle cx="12" cy="10.5" r="2.2" fill="#fff" /><circle cx="9" cy="6.5" r="2.2" fill="#fff" />
  </svg>
)

/** Words on a colour: white, or near-black where the colour is light. */
const inkOn = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16)
  return (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) > 150 ? '#16171c' : '#fff'
}

/** The agents a box can talk to: Claude, the group chats, then the Krea
 *  bots by how much they are used, and the rarely used ones in a list that
 *  folds away. Picking one turns the box to that agent's conversation;
 *  dragging one out of the list gives it a window of its own. */
const Agents: React.FC<{ box: ChatBox; shown: string }> = ({ box, shown }) => {
  const bots = useKreaBots(s => s.bots)
  const groups = useKreaBots(s => s.groups)
  const use = useKreaBots(s => s.use)
  const rareOpen = useKreaBots(s => s.rareOpen)
  const status = useKreaBots(s => s.status)
  const loading = useKreaBots(s => s.loading)
  const error = useKreaBots(s => s.error)
  const disconnected = useKreaBots(s => s.disconnected)
  const claudeBusy = useAgentChat(s => !!s.busy[box.id])
  // The order is worked out when the list is shown, not while it is being
  // read: a row never moves under the pointer because a message was sent.
  const [order] = React.useState(() => Date.now())
  const [useAtOpen] = React.useState(use)
  const { main, rare } = React.useMemo(() => botsByUse(bots, useAtOpen, order), [bots, useAtOpen, order])
  // A link to a group chat being pasted in: the foot line turns to a box for it.
  const [adding, setAdding] = React.useState(false)
  const [link, setLink] = React.useState('')
  const add = () => { const id = addGroup(link); if (id) { showAgent(box.id, id); setAdding(false); setLink('') } }

  // Pressed and let go: the box turns to that agent. Dragged out: a window of its own, where it is dropped.
  const pick = (id: string) => (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('[data-row-x]')) return
    const x0 = e.clientX, y0 = e.clientY
    let out = false
    const move = (ev: PointerEvent) => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10) { out = true; document.body.style.cursor = 'grabbing' } }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
      if (out) pullOutAgent(box.id, id, { x: Math.max(0, ev.clientX - 40), y: Math.max(0, ev.clientY - 16) })
      else showAgent(box.id, id)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const pullHint = '\nDrag out of the list for a window of its own'
  const row = (b: KreaBot) => {
    const st = status[b.id] ?? 'idle'
    return (
      <button key={b.id} data-agent-row={b.id} style={rowStyle(shown === b.id)} onPointerDown={pick(b.id)}
        title={`${b.name} · ${STATUS[st].words}\n${b.role}${b.persona && b.persona !== b.role ? `\n${b.persona}` : ''}${b.isOwner ? '' : `\nShared by ${b.ownerName || 'the workspace'}`}${pullHint}`}>
        <BotFace bot={b} />
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</span>
        <span style={dot(st)} />
      </button>
    )
  }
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
        {groups.length > 0 && <div style={heading}>GROUP CHATS</div>}
        {groups.map(g => {
          const st = status[g.id] ?? 'idle'
          return (
            <button key={g.id} data-agent-row={g.id} style={rowStyle(shown === g.id)} onPointerDown={pick(g.id)} title={`${g.name} · ${STATUS[st].words}\nA group chat at Krea: your words go to its lead bot, or to the bot you name with @Name${pullHint}`}>
              <GroupFace />
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.name}</span>
              <span data-row-x role="button" aria-label={`Take ${g.name} off the list`} title="Take this group chat off the list (it stays at Krea)"
                onClick={e => { e.stopPropagation(); if (shown === g.id) showAgent(box.id, ''); removeGroup(g.id) }}
                style={{ color: 'rgba(255,255,255,0.4)', fontSize: 10, padding: '0 2px', flexShrink: 0 }}>✕</span>
              <span style={dot(st)} />
            </button>
          )
        })}
        {main.length > 0 && <div style={heading}>KREA BOTS</div>}
        {main.map(row)}
        {/* The rarely used bots: one line that is always there, lit while its list is open. */}
        {rare.length > 0 && (
          <button data-agent-rare aria-pressed={rareOpen} onClick={() => setRareOpen(!rareOpen)}
            title="Bots you have not talked to from here in the last 30 days. Click to show or hide them."
            style={{ ...rowStyle(false), height: 24, marginTop: 5, fontSize: 9, letterSpacing: 0.8, color: rareOpen ? '#fff' : 'rgba(255,255,255,0.45)', background: rareOpen ? 'rgba(255,255,255,0.1)' : 'rgba(255,255,255,0.04)' }}>
            <span style={{ flex: 1 }}>RARELY USED</span><span>{rare.length}</span><span style={{ fontSize: 10 }}>▾</span>
          </button>
        )}
        {rareOpen && rare.map(row)}
      </div>
      {/* One line of fixed height: the list asked for again, a group chat added, and how that went. */}
      <div style={{ height: 30, display: 'flex', alignItems: 'center', gap: 5, padding: '0 6px', borderTop: '1px solid rgba(255,255,255,0.08)', flexShrink: 0 }}>
        <button style={{ ...small, padding: '2px 7px', opacity: loading ? 0.35 : 1, cursor: loading ? 'default' : 'pointer' }} disabled={loading}
          title="Ask Krea for the list of bots again" aria-label="Refresh the list of Krea bots" onClick={() => void loadBots()}>↻</button>
        <button data-agent-add-group aria-pressed={adding} style={{ ...small, padding: '2px 6px', ...(adding ? { background: 'rgba(255,255,255,0.22)', color: '#fff' } : {}) }}
          title="Add a Krea group chat: paste its link (krea.ai/bots/c/…) and press Enter" onClick={() => setAdding(v => !v)}>+ Group</button>
        {adding
          ? <input autoFocus value={link} onChange={e => setLink(e.target.value)} placeholder="Paste link"
              onKeyDown={e => { if (e.key === 'Enter') add(); else if (e.key === 'Escape') setAdding(false) }}
              style={{ flex: 1, minWidth: 0, height: 20, boxSizing: 'border-box', background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 4, color: '#fff', fontSize: 10.5, padding: '0 4px', outline: 'none', fontFamily: 'inherit' }} />
          : <span title={error || undefined} style={{ flex: 1, minWidth: 0, fontSize: 10.5, color: (error || disconnected) && !loading ? '#ffb0b0' : 'rgba(255,255,255,0.45)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {loading ? 'Asking Krea…' : disconnected ? 'Krea disconnected' : error ? error : bots.length ? `${bots.length} bots` : 'No bots yet'}
            </span>}
      </div>
    </div>
  )
}

/** One chat box: its own lines, its own conversation with Claude, and one with each Krea bot talked to in it. */
const Box: React.FC<{ box: ChatBox; index: number; count: number }> = ({ box, index, count }) => {
  // Whose conversation is shown: a Krea bot's (when it is still on the list), else Claude's.
  const bot = useKreaBots(s => box.agent ? s.bots.find(b => b.id === box.agent) : undefined)
  // ... or a group chat's.
  const group = useKreaBots(s => box.agent ? s.groups.find(g => g.id === box.agent) : undefined)
  const allBots = useKreaBots(s => s.bots)
  const agentId = bot?.id ?? group?.id
  const busy = useAgentChat(s => !!s.busy[talkKey(box.id, agentId)])
  const lines = agentId ? box.talks?.[agentId]?.lines ?? NO_LINES : box.lines
  const who = bot?.name ?? group?.name ?? 'Claude'
  // The window wears its agent's colour (the bot's own at Krea), with its icon and name on top.
  const tint = bot?.color ?? (group ? GROUP_COLOR : undefined)
  const ink = tint ? inkOn(tint) : '#fff'
  const headBtn: React.CSSProperties = tint ? { ...small, background: 'rgba(0,0,0,0.38)', border: '1px solid rgba(255,255,255,0.2)', color: '#fff' } : small
  // What is typed and not yet sent is kept apart for each agent.
  const [drafts, setDrafts] = React.useState<Record<string, string>>({})
  const draft = drafts[agentId ?? ''] ?? ''
  const setDraft = (v: string) => setDrafts(d => ({ ...d, [agentId ?? '']: v }))
  // In a group chat, an @ being typed: the bots it could name. Tab takes the first.
  const at = group ? /(^|\s)@([^\s@]*)$/.exec(draft) : null
  const named = at ? allBots.filter(b => b.name.toLowerCase().startsWith(at[2].toLowerCase())).slice(0, 6) : []
  const nameIt = () => { if (at && named[0]) setDraft(draft.slice(0, draft.length - at[2].length) + named[0].name + ' ') }
  // Dropped on the canvas, it stays on its canvas spot as the view moves.
  const pan = useCanvasStore(s => box.world ? s.pan : NO_PAN)
  const zoom = useCanvasStore(s => box.world ? s.zoom : 1)
  const listRef = React.useRef<HTMLDivElement>(null)
  // The newest line stays in view.
  React.useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight }, [lines, busy])

  const send = () => {
    if (!draft.trim() || busy) return
    if (agentId) void sendToBot(box.id, agentId, draft); else void sendChat(box.id, draft)
    setDraft('')
  }
  // Its place: where it was dragged to, or its turn in the row from the right.
  const side = box.solo ? 0 : SIDE
  const place: React.CSSProperties = box.world
    ? { left: Math.round(pan.x + box.world.x * zoom), top: Math.round(pan.y + box.world.y * zoom) }
    : box.at
      ? { left: Math.max(side, Math.min(window.innerWidth - 80, box.at.x)), top: Math.max(0, Math.min(window.innerHeight - 40, box.at.y)) }
      : { right: BOX.right + index * (BOX.width + SIDE + BOX.gap), bottom: BOX.bottom }
  const free = !!(box.world || box.at)
  // Pinned to the screen, or (unlit) dropped on the canvas where it is now.
  const pin = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.closest('[data-agent-chat]')!.getBoundingClientRect()
    pinChatBox(box.id, !!box.world, { x: r.left, y: r.top })
  }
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
        ...(k !== 1 ? { transform: `scale(${k})`, transformOrigin: free ? '0 0' : '100% 100%' } : {}),
      }}
    >
      {!box.solo && <Agents box={box} shown={agentId ?? ''} />}
      {/* The box itself; the grips it is sized by lie over it, corners included. */}
      <div style={{
        width: '100%', height: '100%', display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
        background: 'rgba(20,21,27,0.97)', border: `1px solid ${tint ?? 'rgba(255,255,255,0.14)'}`, borderRadius: box.solo ? 12 : '0 12px 12px 0',
        boxShadow: '0 12px 40px rgba(0,0,0,0.55)', color: '#fff', fontSize: 13, overflow: 'hidden',
      }}>
      <div onPointerDown={drag} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 10px 9px 12px', borderBottom: '1px solid rgba(255,255,255,0.08)', flexShrink: 0, cursor: 'grab', userSelect: 'none', ...(tint ? { background: tint, color: ink } : {}) }}>
        {bot ? <BotFace bot={bot} /> : group ? <GroupFace /> : <span style={{ width: 9, height: 9, borderRadius: 5, background: ACCENT, flexShrink: 0 }} />}
        <span style={{ fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={bot?.role}>{who}{!agentId && count > 1 ? ` ${index + 1}` : ''}</span>
        <button style={headBtn} title="Another chat box, with a history of its own" onClick={addChatBox}>New box</button>
        <button style={headBtn} title={group ? 'Clear what was said here: the group chat itself stays as it is at Krea' : agentId ? `Start a fresh conversation with ${who} in this box: a new chat at Krea` : 'Start a fresh conversation in this box: Claude will not remember this one'} onClick={() => newChat(box.id, agentId)}>New chat</button>
        <button data-chat-pin aria-pressed={!box.world} style={{ ...headBtn, ...(box.world ? { opacity: 0.55 } : { background: tint ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.85)', color: '#16171c' }) }} title="Lit: pinned to the screen. Unlit: dropped on the canvas, where it stays by the work as you move the view." onClick={pin}>Pin</button>
        <button style={headBtn} title={count > 1 ? 'Close this box: what was said in it goes' : 'Put the box away'} aria-label="Close" onClick={() => closeChatBox(box.id)}>✕</button>
      </div>
      <div ref={listRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 7 }}>
        {lines.length === 0 && (
          <div style={{ margin: 'auto', textAlign: 'center', color: 'rgba(255,255,255,0.45)', lineHeight: 1.5, padding: '0 18px' }}>
            {bot
              ? <>{bot.role}<br /><br />What you type here goes to {who} at Krea. Its work comes back as cards, filed behind the card it was made from. It spends Krea credits.</>
              : group
              ? <>What you type here goes to this group chat at Krea: to its lead bot, or to the bot you name with @Name. Their work comes back as cards. It spends Krea credits.</>
              : 'Ask Claude to work on the canvas with you. It can read your cards and decks, make new ones, and change what you ask it to.'}
          </div>
        )}
        {lines.map(l => l.who === 'did'
          ? <div key={l.id} style={{ alignSelf: 'flex-start', color: ACCENT, fontSize: 11.5, padding: '0 4px' }}>▸ {l.text}</div>
          : <div key={l.id} style={{ ...bubble(l.who), ...(l.who === 'bot' && tint ? { borderLeft: `3px solid ${tint}` } : {}), maxWidth: '88%', padding: '7px 10px', borderRadius: 10, lineHeight: 1.4, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>{l.who === 'claude' || l.who === 'bot' ? words(l.text) : l.text}</div>)}
      </div>
      {/* One line of fixed height, always there, so nothing shifts when Claude starts or stops. */}
      <div style={{ height: 20, padding: '0 14px', fontSize: 11.5, color: 'rgba(255,255,255,0.5)', flexShrink: 0 }}>{busy ? `${who} is working…` : named.length ? `Tab: ${named.map(b => '@' + b.name).join('  ')}` : ''}</div>
      <div style={{ display: 'flex', gap: 8, padding: '0 10px 10px', flexShrink: 0 }}>
        <textarea
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } else if (e.key === 'Tab' && named.length) { e.preventDefault(); nameIt() } }}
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
            onClick={() => stopChat(box.id, agentId)} disabled={!busy}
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
