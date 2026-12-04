import React from 'react'
import ReactDOM from 'react-dom'
import { PinControl } from './PinControl'
import { DIM, INK, LINE, PANEL_BG } from '../CardBacks/cardBackUi'
import { addChatBox, closeChatBox, moveChatBox, newChat, pinChatBox, pullOutAgent, sendChat, sendToBot, shapeChatBox, showAgent, stopChat, talkKey, useAgentChat, type ChatBox } from '../../utils/agentChat'
import { addGroup, botsByUse, GROUP_COLOR, loadBots, mainBots, PERSON_COLOR, removeGroup, scanActivity, setRareOpen, useKreaBots, type BotStatus, type KreaBot } from '../../utils/kreaBots'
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
// VidBars' own look (Brian 2026-12-03: "make it look like it's part of
// VidBars, not part of Claude or a random chat app"): the black of the top
// bar, the panels' blue-black, and its blue for what is lit.
const ACCENT = 'rgba(150,200,255,0.95)'
const LIT_BG = 'rgba(120,170,255,0.22)', LIT_LINE = 'rgba(120,170,255,0.5)'
const EDGE = 'rgba(255,255,255,0.1)'
/** A header in an agent's colour, the way a card's header wears its card's: the colour at a quarter strength over black. */
const headTint = (hex: string): string => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},0.28)` }
const NO_LINES: never[] = []
const NO_PAN = { x: 0, y: 0 }
let askedForBots = false

const bubble = (who: string): React.CSSProperties => who === 'me'
  ? { alignSelf: 'flex-end', background: LIT_BG, border: `1px solid ${LIT_LINE}`, color: '#fff' }
  : who === 'error'
    ? { alignSelf: 'flex-start', background: 'rgba(255,90,90,0.14)', border: '1px solid rgba(255,90,90,0.35)', color: '#ffc9c9' }
    : { alignSelf: 'flex-start', background: 'rgba(255,255,255,0.035)', border: `1px solid ${LINE}`, color: INK }

/** Claude's words with **bold** shown as bold; everything else as written. */
const words = (text: string): React.ReactNode =>
  text.split(/(\*\*[^*\n]+\*\*)/g).map((part, i) =>
    /^\*\*[^*\n]+\*\*$/.test(part) ? <b key={i}>{part.slice(2, -2)}</b> : part)

const small: React.CSSProperties = {
  background: 'rgba(255,255,255,0.035)', border: `1px solid ${EDGE}`, color: INK,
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
export const BotFace: React.FC<{ bot: KreaBot }> = ({ bot }) => {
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
  border: 'none', width: '100%', textAlign: 'left', color: INK, fontSize: 12, fontFamily: 'inherit',
  background: on ? LIT_BG : 'transparent', boxShadow: on ? `inset 0 0 0 1px ${LIT_LINE}` : 'none',
})
const dot = (st: BotStatus): React.CSSProperties => ({ width: 7, height: 7, borderRadius: 4, background: STATUS[st].color, flexShrink: 0 })
const heading: React.CSSProperties = { fontSize: 9, letterSpacing: 0.8, color: DIM, padding: '7px 6px 3px', flexShrink: 0 }

/** Where a window pulled out of the list lands: its top-left, a little up and left of the mouse so the mouse holds its header. */
const landing = (ev: { clientX: number; clientY: number }) => ({ x: Math.max(0, ev.clientX - 40), y: Math.max(0, ev.clientY - 16) })

/** A group chat's small mark: three heads together. */
const GroupFace: React.FC = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" style={{ flexShrink: 0, display: 'block' }}>
    <rect x="1" y="1" width="16" height="16" rx="5" fill={GROUP_COLOR} stroke="rgba(255,255,255,0.35)" strokeWidth="1" />
    <circle cx="6" cy="10.5" r="2.2" fill="#fff" /><circle cx="12" cy="10.5" r="2.2" fill="#fff" /><circle cx="9" cy="6.5" r="2.2" fill="#fff" />
  </svg>
)

/** A person's small mark: a head and shoulders. */
const PersonFace: React.FC = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" style={{ flexShrink: 0, display: 'block' }}>
    <rect x="1" y="1" width="16" height="16" rx="8" fill={PERSON_COLOR} stroke="rgba(255,255,255,0.35)" strokeWidth="1" />
    <circle cx="9" cy="7" r="2.6" fill="#fff" /><path d="M4.4 14.2 a4.6 4.2 0 0 1 9.2 0 z" fill="#fff" />
  </svg>
)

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
  const scanning = useKreaBots(s => s.scanning)
  // The order follows the bots' activity at Krea; it changes only when that is read afresh (↻).
  const rank = useKreaBots(s => s.rank)
  const members = useKreaBots(s => s.members)
  const people = useKreaBots(s => s.people)
  // The bots in the group chats listed are the main list; everybody else is with the rarely used.
  const inGroup = React.useMemo(() => mainBots(groups, members), [groups, members])
  const { main, rare } = React.useMemo(() => botsByUse(bots, use, rank, inGroup), [bots, use, rank, inGroup])
  // A link to a group chat being pasted in: the foot line turns to a box for it.
  const [adding, setAdding] = React.useState(false)
  const [link, setLink] = React.useState('')
  // A row being dragged out of the list: whose, and where its window's top-left is.
  const [pulling, setPulling] = React.useState<{ id: string; x: number; y: number } | null>(null)
  const add = () => { const id = addGroup(link); if (id) { showAgent(box.id, id); setAdding(false); setLink('') } }

  // Pressed and let go: the box turns to that agent. Dragged out: a window of its own, where it is dropped.
  const pick = (id: string) => (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('[data-row-x]')) return
    const x0 = e.clientX, y0 = e.clientY
    let out = false
    // Once it is clearly a drag, the window being pulled out shows under the mouse, where it will land.
    const move = (ev: PointerEvent) => {
      if (!out && Math.hypot(ev.clientX - x0, ev.clientY - y0) <= 10) return
      out = true
      document.body.style.cursor = 'grabbing'
      setPulling({ id, ...landing(ev) })
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
      setPulling(null)
      if (out) pullOutAgent(box.id, id, landing(ev))
      else showAgent(box.id, id)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const pulled = pulling ? bots.find(b => b.id === pulling.id) : undefined
  const pulledGroup = pulling && !pulled ? groups.find(g => g.id === pulling.id) : undefined
  const pulledPerson = pulling && !pulled && !pulledGroup ? people.find(p => p.id === pulling.id) : undefined
  const pullTint = pulled?.color ?? (pulledPerson ? PERSON_COLOR : GROUP_COLOR)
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
      display: 'flex', flexDirection: 'column', background: '#000', border: `1px solid ${EDGE}`,
      borderRadius: '12px 0 0 12px', boxShadow: '0 12px 40px rgba(0,0,0,0.55)', color: INK, overflow: 'hidden', userSelect: 'none', fontFamily: 'system-ui, sans-serif',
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
        {people.length > 0 && <div style={heading}>PEOPLE</div>}
        {people.map(p => {
          const st = status[p.id] ?? 'idle'
          return (
            <button key={p.id} data-agent-row={p.id} style={rowStyle(shown === p.id)} onPointerDown={pick(p.id)} title={`${p.name} · a person in ${groups.find(g => g.id === p.groupId)?.name ?? 'your group chat'} at Krea\nYour words are posted in that chat, to @${p.name}. They answer in their own time: what they wrote since shows the next time you write.${pullHint}`}>
              <PersonFace />
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
              <span style={dot(st)} />
            </button>
          )
        })}
        {main.length > 0 && <div style={heading}>KREA BOTS</div>}
        {main.map(row)}
        {/* The rarely used bots: one line that is always there, lit while its list is open. */}
        {rare.length > 0 && (
          <button data-agent-rare aria-pressed={rareOpen} onClick={() => setRareOpen(!rareOpen)}
            title={inGroup ? 'Bots that are not in your Krea group chat. Click to show or hide them.' : rank ? `Everybody below the top ${rank.top} in the ranking ${rank.by || 'a bot'} gave of the bots' activity at Krea. Click to show or hide them.` : 'Bots with no activity in your Krea chats in the last 30 days. Click to show or hide them.'}
            style={{ ...rowStyle(false), height: 24, marginTop: 5, fontSize: 9, letterSpacing: 0.8, color: rareOpen ? '#fff' : DIM, background: rareOpen ? LIT_BG : 'rgba(255,255,255,0.035)', boxShadow: rareOpen ? `inset 0 0 0 1px ${LIT_LINE}` : 'none' }}>
            <span style={{ flex: 1 }}>RARELY USED</span><span>{rare.length}</span><span style={{ fontSize: 10 }}>▾</span>
          </button>
        )}
        {rareOpen && rare.map(row)}
      </div>
      {/* The window being pulled out, following the mouse: on the page itself, clear of this box's own scaling. */}
      {pulling && ReactDOM.createPortal(
        <div data-agent-pulling style={{
          position: 'fixed', left: pulling.x, top: pulling.y, width: BOX.width, height: BOX.height, zIndex: 9500, pointerEvents: 'none',
          boxSizing: 'border-box', background: PANEL_BG, border: `1px solid ${LIT_LINE}`, borderRadius: 12, overflow: 'hidden', opacity: 0.88,
          boxShadow: '0 16px 48px rgba(0,0,0,0.6)', color: INK, fontSize: 13, fontFamily: 'system-ui, sans-serif', display: 'flex', flexDirection: 'column',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 12px', height: 42, boxSizing: 'border-box', borderBottom: `1px solid ${LINE}`, background: '#000', backgroundImage: `linear-gradient(${headTint(pullTint)}, ${headTint(pullTint)})`, boxShadow: `inset 0 2px 0 ${pullTint}` }}>
            {pulled ? <BotFace bot={pulled} /> : pulledPerson ? <PersonFace /> : <GroupFace />}
            <span style={{ fontWeight: 600 }}>{pulled?.name ?? pulledGroup?.name ?? pulledPerson?.name ?? ''}</span>
          </div>
          <div style={{ margin: 'auto', color: DIM, padding: '0 18px', textAlign: 'center' }}>Let go to open this conversation here</div>
        </div>, document.body)}
      {/* One line of fixed height: the list asked for again, a group chat added, and how that went. */}
      <div style={{ height: 30, display: 'flex', alignItems: 'center', gap: 5, padding: '0 6px', borderTop: `1px solid ${LINE}`, flexShrink: 0 }}>
        <button style={{ ...small, padding: '2px 7px', opacity: loading || scanning ? 0.35 : 1, cursor: loading || scanning ? 'default' : 'pointer' }} disabled={loading || scanning}
          title="Ask Krea again: the list of bots, and how active each has been in your chats there" aria-label="Refresh the list of Krea bots" onClick={() => void loadBots().then(scanActivity)}>↻</button>
        <button data-agent-add-group aria-pressed={adding} style={{ ...small, padding: '2px 6px', ...(adding ? { background: LIT_BG, border: `1px solid ${LIT_LINE}`, color: '#fff' } : {}) }}
          title="Add a Krea group chat: paste its link (krea.ai/bots/c/…) and press Enter" onClick={() => setAdding(v => !v)}>+ Group</button>
        {adding
          ? <input autoFocus value={link} onChange={e => setLink(e.target.value)} placeholder="Paste link"
              onKeyDown={e => { if (e.key === 'Enter') add(); else if (e.key === 'Escape') setAdding(false) }}
              style={{ flex: 1, minWidth: 0, height: 20, boxSizing: 'border-box', background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 4, color: '#fff', fontSize: 10.5, padding: '0 4px', outline: 'none', fontFamily: 'inherit' }} />
          : <span title={error || undefined} style={{ flex: 1, minWidth: 0, fontSize: 10.5, color: (error || disconnected) && !loading ? '#ffb0b0' : 'rgba(255,255,255,0.45)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {loading ? 'Asking Krea…' : scanning ? 'Reading Krea…' : disconnected ? 'Krea disconnected' : error ? error : bots.length ? `${bots.length} bots` : 'No bots yet'}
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
  // ... or a person's in one.
  const person = useKreaBots(s => box.agent ? s.people.find(p => p.id === box.agent) : undefined)
  const allBots = useKreaBots(s => s.bots)
  const agentId = bot?.id ?? group?.id ?? person?.id
  const busy = useAgentChat(s => !!s.busy[talkKey(box.id, agentId)])
  const lines = agentId ? box.talks?.[agentId]?.lines ?? NO_LINES : box.lines
  const who = bot?.name ?? group?.name ?? person?.name ?? 'Claude'
  // The window wears its agent's colour (the bot's own at Krea), with its icon and name on top.
  const tint = bot?.color ?? (group ? GROUP_COLOR : person ? PERSON_COLOR : undefined)
  const headBtn = small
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
  const pin = () => {
    const r = document.querySelector(`[data-agent-chat="${box.id}"]`)?.getBoundingClientRect()
    if (r) pinChatBox(box.id, !!box.world, { x: r.left, y: r.top })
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
  // On the canvas it grows and shrinks with the view, from the zoom it was dropped at; `shown` is its scale on screen.
  const ride = box.world && box.worldZoom ? zoom / box.worldZoom : 1
  const shown = k * ride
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
      else { nw = Math.max(BOX.minW, w + dx / shown); nh = Math.max(BOX.minH, h + dy / shown) }
      shapeChatBox(box.id, {
        at: { x: g.l ? r.right - nw * nk * ride : r.left, y: g.t ? r.bottom - nh * nk * ride : r.top },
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
        ...(shown !== 1 ? { transform: `scale(${shown})`, transformOrigin: free ? '0 0' : '100% 100%' } : {}),
      }}
    >
      {!box.solo && <Agents box={box} shown={agentId ?? ''} />}
      {/* The box itself; the grips it is sized by lie over it, corners included. */}
      <div style={{
        width: '100%', height: '100%', display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
        background: PANEL_BG, border: `1px solid ${EDGE}`, borderRadius: box.solo ? 12 : '0 12px 12px 0',
        boxShadow: '0 12px 40px rgba(0,0,0,0.55)', color: INK, fontSize: 13, overflow: 'hidden', fontFamily: 'system-ui, sans-serif',
      }}>
      <div onPointerDown={drag} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '9px 10px 9px 12px', borderBottom: `1px solid ${LINE}`, flexShrink: 0, cursor: 'grab', userSelect: 'none', background: '#000', ...(tint ? { backgroundImage: `linear-gradient(${headTint(tint)}, ${headTint(tint)})`, boxShadow: `inset 0 2px 0 ${tint}` } : {}) }}>
        {bot ? <BotFace bot={bot} /> : group ? <GroupFace /> : person ? <PersonFace /> : <span style={{ width: 9, height: 9, borderRadius: 5, background: ACCENT, flexShrink: 0 }} />}
        <span style={{ fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={bot?.role}>{who}{!agentId && count > 1 ? ` ${index + 1}` : ''}</span>
        <button style={headBtn} title="Another chat box, with a history of its own" onClick={addChatBox}>New box</button>
        <button style={headBtn} title={group || person ? 'Clear what was said here: the group chat itself stays as it is at Krea' : agentId ? `Start a fresh conversation with ${who} in this box: a new chat at Krea` : 'Start a fresh conversation in this box: Claude will not remember this one'} onClick={() => newChat(box.id, agentId)}>New chat</button>
        {/* VidBars' own pin: lit, pinned to the screen; unlit, dropped on the canvas where it is. */}
        <span data-chat-pin aria-pressed={!box.world} style={{ display: 'flex', padding: '0 3px' }}><PinControl pinned={!box.world} onToggle={pin} size={15} /></span>
        <button style={headBtn} title={count > 1 ? 'Close this box: what was said in it goes' : 'Put the box away'} aria-label="Close" onClick={() => closeChatBox(box.id)}>✕</button>
      </div>
      <div ref={listRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 7 }}>
        {lines.length === 0 && (
          <div style={{ margin: 'auto', textAlign: 'center', color: DIM, lineHeight: 1.5, padding: '0 18px' }}>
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
      <div style={{ height: 20, padding: '0 14px', fontSize: 11.5, color: DIM, flexShrink: 0 }}>{busy ? `${who} is working…` : named.length ? `Tab: ${named.map(b => '@' + b.name).join('  ')}` : ''}</div>
      <div style={{ display: 'flex', gap: 8, padding: '0 10px 10px', flexShrink: 0 }}>
        <textarea
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } else if (e.key === 'Tab' && named.length) { e.preventDefault(); nameIt() } }}
          placeholder={`Say something to ${who}`}
          rows={2}
          style={{
            flex: 1, resize: 'none', height: 46, boxSizing: 'border-box', background: 'rgba(0,0,0,0.35)',
            border: `1px solid ${EDGE}`, borderRadius: 8, color: '#fff', padding: '6px 9px', fontSize: 13,
            fontFamily: 'inherit', outline: 'none',
          }}
        />
        {/* Send and Stop are two buttons side by side; each is lit only when it can be used. */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, width: 54 }}>
          <button
            onClick={send} disabled={busy || !draft.trim()}
            style={{ flex: 1, borderRadius: 6, border: `1px solid ${LIT_LINE}`, fontSize: 12, fontWeight: 600, cursor: busy || !draft.trim() ? 'default' : 'pointer', background: LIT_BG, color: '#fff', opacity: busy || !draft.trim() ? 0.35 : 1 }}
          >Send</button>
          <button
            onClick={() => stopChat(box.id, agentId)} disabled={!busy}
            style={{ flex: 1, borderRadius: 6, border: `1px solid ${EDGE}`, fontSize: 12, cursor: busy ? 'pointer' : 'default', background: 'rgba(255,255,255,0.035)', color: INK, opacity: busy ? 1 : 0.35 }}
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
    if (!useKreaBots.getState().bots.length) void loadBots().then(scanActivity)
    else void scanActivity()
  }, [open])
  if (!open) return null
  return <>{boxes.map((b, i) => <Box key={b.id} box={b} index={i} count={boxes.length} />)}</>
}
