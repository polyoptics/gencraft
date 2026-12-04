// agentChat.ts — the chat boxes inside VidBars (Brian 2026-11-18): talk to
// Claude from the app, and Claude works on the canvas through the
// connector (utils/agentDoor) with its pointer showing (utils/agentCursor).
//
// Each message is sent to the dev server (/api/agent-chat, vite.config.ts),
// which runs Claude Code on this PC under the plan already signed in and
// passes back what it prints, one event a line. A conversation carries on
// by its session id; Claude Code keeps the conversations on this PC.
//
// There can be several boxes, and each has its own history (Brian
// 2026-11-18): its own lines, its own conversation with Claude, nothing
// shared between them but the canvas they all work on. The boxes and what
// was said in them are kept (localStorage) so they are there after a
// restart. "New conversation" starts a box afresh.
//
// Krea bots (Brian 2026-12-03, utils/kreaBots): a box's side list names
// Claude and then the artist's bots. Picking a bot turns the box to that
// bot's own conversation, kept beside Claude's (which is untouched), and
// what the artist types there goes to the bot: Claude Code carries it over
// the Krea connector and brings the bot's words and work back. While a bot
// works its own pointer shows on the canvas, in its colour.
//
// Kept apart from how it looks (components/UI/AgentChat.tsx): the boxes'
// look and place are Brian's to decide.

import { create } from 'zustand'
import { blocksOf, resultText, runClaude, type RunEvent } from './agentRun'
import { agentHold, agentRest, agentSpotOfCard, agentWear, useAgentCursor } from './agentCursor'
import { botBrief, botById, groupBrief, groupById, personBrief, personById, isKreaTool, noteChat, noteConnector, setBotStatus, useKreaBots, type BotStatus } from './kreaBots'
import { useBoardsStore } from '../store/boardsStore'
import { useCanvasStore } from '../store/canvasStore'

export interface ChatLine {
  id: number
  /** me: the artist; claude: its words; bot: a Krea bot's words; did: a
   *  few words on a tool used; error: something that stopped it. */
  who: 'me' | 'claude' | 'bot' | 'did' | 'error'
  text: string
}

/** The talk with one Krea bot in one box. */
export interface BotTalk {
  lines: ChatLine[]
  /** The conversation Claude Code carries on as the go-between. */
  session: string
  /** The bot's own chat at Krea, once the first message opened one. */
  chatId?: string
}

export interface ChatBox {
  id: string
  lines: ChatLine[]
  /** The conversation Claude Code carries on. Empty: the next message starts one. */
  session: string
  /** Where its top-left is, screen px, once it has been dragged. Absent: its place in the row. */
  at?: { x: number; y: number }
  /** Its own width and height, px, once an edge or corner has been dragged. Absent: the plain size. */
  size?: { w: number; h: number }
  /** The whole box bigger or smaller (Shift + a corner). Absent: 1. */
  scale?: number
  /** Whose conversation the box shows: a Krea bot's id. Absent: Claude's. */
  agent?: string
  /** The talks with Krea bots held in this box, by bot id. */
  talks?: Record<string, BotTalk>
  /** A window pulled out for one bot (or group chat): it shows only that
   *  agent's conversation, with no list of agents beside it. */
  solo?: boolean
  /** Dropped on the canvas: where its top-left is, canvas units, so it
   *  stays by the work as the view moves. Absent: pinned to the screen. */
  world?: { x: number; y: number }
  /** The canvas zoom it was dropped at: there it is its own size, and it
   *  grows and shrinks with the view from there, as anything on the canvas
   *  does (Brian 2026-12-03: "When I zoom in and out in the canvas, I don't
   *  want to see the chat box auto resizing"). */
  worldZoom?: number
}

interface AgentChatState {
  /** The boxes are on screen. */
  open: boolean
  boxes: ChatBox[]
  /** The conversations being worked in right now, by talkKey. Not kept. */
  busy: Record<string, boolean>
}

const KEY = 'vidbars.agentChat'
const KEEP = 400
const newId = () => Math.random().toString(36).slice(2, 10)

function load(): ChatBox[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null')
    if (v && Array.isArray(v.boxes)) return v.boxes.filter((b: ChatBox) => b && typeof b.id === 'string' && Array.isArray(b.lines)).map(soundTalks)
    // The first version kept one conversation.
    if (v && Array.isArray(v.lines)) return [{ id: newId(), lines: v.lines, session: typeof v.session === 'string' ? v.session : '' }]
  } catch { /* private window */ }
  return []
}

/** A kept box with only talks that are whole. */
function soundTalks(b: ChatBox): ChatBox {
  if (!b.talks || typeof b.talks !== 'object') return { ...b, talks: undefined, agent: undefined }
  const talks = Object.fromEntries(Object.entries(b.talks).filter(([, t]) => t && Array.isArray(t.lines) && typeof t.session === 'string'))
  return { ...b, talks, agent: typeof b.agent === 'string' ? b.agent : undefined, world: b.world && typeof b.world.x === 'number' && typeof b.world.y === 'number' ? b.world : undefined, worldZoom: typeof b.worldZoom === 'number' && b.worldZoom > 0 ? b.worldZoom : undefined }
}

/** Were the boxes on screen when the app was last closed or reloaded? */
function wasOpen(): boolean {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null')?.open === true } catch { return false }
}

const kept = load()
// Left open, the boxes are there again after a restart or a reload (Brian 2026-11-18).
export const useAgentChat = create<AgentChatState>(() => ({ open: kept.length > 0 && wasOpen(), busy: {}, boxes: kept }))

useAgentChat.subscribe((s, was) => {
  if (s.boxes === was.boxes && s.open === was.open) return
  try { localStorage.setItem(KEY, JSON.stringify({ open: s.open, boxes: s.boxes.map(b => ({
    ...b, lines: b.lines.slice(-KEEP),
    ...(b.talks ? { talks: Object.fromEntries(Object.entries(b.talks).map(([id, t]) => [id, { ...t, lines: t.lines.slice(-KEEP) }])) } : {}),
  })) })) } catch { /* private window */ }
})

let nextId = Math.max(0, ...useAgentChat.getState().boxes.flatMap(b => [...b.lines, ...Object.values(b.talks ?? {}).flatMap(t => t.lines)].map(l => l.id))) + 1

/** The name a conversation goes by where the busy ones are kept: Claude's in a box, or a bot's. */
export const talkKey = (boxId: string, botId?: string): string => botId ? `${boxId}:${botId}` : boxId
const NO_TALK: BotTalk = { lines: [], session: '' }

const patch = (boxId: string, fn: (b: ChatBox) => ChatBox) =>
  useAgentChat.setState(s => ({ boxes: s.boxes.map(b => b.id === boxId ? fn(b) : b) }))
const patchTalk = (boxId: string, botId: string, fn: (t: BotTalk) => BotTalk) =>
  patch(boxId, b => ({ ...b, talks: { ...b.talks, [botId]: fn(b.talks?.[botId] ?? NO_TALK) } }))
/** A line said: in Claude's conversation, or with `botId` in that bot's. */
const add = (boxId: string, who: ChatLine['who'], text: string, botId?: string) => {
  const more = (lines: ChatLine[]) => [...lines, { id: nextId++, who, text }].slice(-KEEP)
  if (botId) patchTalk(boxId, botId, t => ({ ...t, lines: more(t.lines) }))
  else patch(boxId, b => ({ ...b, lines: more(b.lines) }))
}

const stoppers = new Map<string, AbortController>()

/** Show or hide the boxes (the top bar's button). Shown with none yet: the first one is made. */
export function toggleChat(): void {
  useAgentChat.setState(s => s.open ? { open: false } : { open: true, boxes: s.boxes.length ? s.boxes : [{ id: newId(), lines: [], session: '' }] })
}

/** Another box, with a history of its own. */
export function addChatBox(): void {
  useAgentChat.setState(s => ({ open: true, boxes: [...s.boxes, { id: newId(), lines: [], session: '' }] }))
}

/** Close a box: it and what was said in it go. The last one is only put away. */
export function closeChatBox(boxId: string): void {
  if (useAgentChat.getState().boxes.length <= 1) { useAgentChat.setState({ open: false }); return }
  for (const key of [...stoppers.keys()]) if (key === boxId || key.startsWith(boxId + ':')) stoppers.get(key)?.abort()
  useAgentChat.setState(s => ({ boxes: s.boxes.filter(b => b.id !== boxId) }))
}

/** A screen spot, as the canvas spot under it. */
const worldOf = (at: { x: number; y: number }): { x: number; y: number } => {
  const { pan, zoom } = useCanvasStore.getState()
  return { x: (at.x - pan.x) / zoom, y: (at.y - pan.y) / zoom }
}

/** A box dragged to a place of its own (screen px; one on the canvas keeps the canvas spot under it). */
export function moveChatBox(boxId: string, at: { x: number; y: number }): void {
  patch(boxId, b => ({ ...b, at, ...(b.world ? { world: worldOf(at) } : {}) }))
}

/** Pin a box to the screen, or (off) drop it on the canvas where it is now:
 *  `at` is its top-left on screen at this moment. */
export function pinChatBox(boxId: string, pinned: boolean, at: { x: number; y: number }): void {
  const zoom = useCanvasStore.getState().zoom
  patch(boxId, b => {
    // Dropped: it is its own size at this zoom. Pinned again: it keeps the size it has on screen now.
    if (!pinned) return { ...b, at, world: worldOf(at), worldZoom: zoom }
    const k = (b.scale ?? 1) * (b.world && b.worldZoom ? zoom / b.worldZoom : 1)
    return { ...b, at, world: undefined, worldZoom: undefined, scale: Math.abs(k - 1) < 0.001 ? undefined : Math.round(k * 1000) / 1000 }
  })
}

/** Pull agent `agentId` (a Krea bot or group chat) out of box `boxId` into
 *  a window of its own at `at`: just that conversation. What was said with
 *  it in the box goes along, unless it is being worked in right now. */
export function pullOutAgent(boxId: string, agentId: string, at: { x: number; y: number }): void {
  const st = useAgentChat.getState()
  const from = st.boxes.find(b => b.id === boxId)
  if (!from) return
  const moving = st.busy[talkKey(boxId, agentId)] ? undefined : from.talks?.[agentId]
  const made: ChatBox = { id: newId(), lines: [], session: '', agent: agentId, solo: true, at, ...(moving ? { talks: { [agentId]: moving } } : {}) }
  useAgentChat.setState(s => ({
    boxes: [...s.boxes.map(b => {
      if (b.id !== boxId || !moving) return b
      const talks = { ...b.talks }
      delete talks[agentId]
      return { ...b, talks, agent: b.agent === agentId ? undefined : b.agent }
    }), made],
  }))
}

/** A box reshaped (an edge or corner dragged) or scaled whole (Shift + a corner). */
export function shapeChatBox(boxId: string, to: { at: { x: number; y: number }; size: { w: number; h: number }; scale: number }): void {
  patch(boxId, b => ({ ...b, at: to.at, ...(b.world ? { world: worldOf(to.at) } : {}), size: to.size, scale: to.scale === 1 ? undefined : to.scale }))
}

/** The few words shown for a tool Claude used: its own (`doing`), or the tool's name in plain words. */
function didText(name: string, input: Record<string, unknown> | undefined): string {
  const doing = typeof input?.doing === 'string' ? input.doing.trim() : ''
  if (doing) return doing
  // Its own housekeeping (finding a tool, thinking aloud) is not shown.
  if (!name.startsWith('mcp__')) return ''
  return name.replace(/^mcp__/, '').replace(/^vidbars__/, '').replace(/__/g, ': ').replace(/_/g, ' ')
}

/** The bot at work, out of what a Krea bots tool handed back: the first of
 *  those it says are working (by id or name), read loosely. */
function workingBot(raw: string): string | undefined {
  try {
    const w = (JSON.parse(raw) as { working?: unknown }).working
    for (const x of Array.isArray(w) ? w : []) {
      const o = x as { id?: unknown; botId?: unknown; name?: unknown } | string
      const id = typeof o === 'string' ? o : typeof o?.id === 'string' ? o.id : typeof o?.botId === 'string' ? o.botId : ''
      const name = typeof o === 'string' ? o : typeof o?.name === 'string' ? o.name : ''
      const bot = useKreaBots.getState().bots.find(b => b.id === id || (!!name && b.name === name))
      if (bot) return bot.id
    }
  } catch { /* cut short */ }
  return undefined
}

/** Which bot each Krea chat opened by Claude is with, by chat id. */
const chatBot = new Map<string, string>()
/** Which Krea bots tool each call in Claude's own runs was, by call id. */
const kinds = new Map<string, string>()

// ── The pointer follows the bots' turns ─────────────────────────────────
// Brian 2026-12-04: "I want to test and look at the way the Claude prompt
// changes with the agents. The more change, the better ... If Biscuit's
// talking with Pirot or somebody else ... if we have access to any
// information, let's use it." What the Krea tools hand back already holds
// each new message with who wrote it, and a line for each hand-off
// ("Biscuit is working with Wobble: ..."): the pointer plays through them,
// wearing each bot in turn with a few of its words. Nothing more is asked
// of Krea for it.

/** One turn the pointer shows: whose colours, and the words in its bubble. */
type Turn = { who?: string; text: string }
/** How long each turn shows. */
const TURN_MS = 1700
/** The most turns played from one answer of Krea's: the newest ones. */
const TURNS = 6
/** The newest message already played, by chat id. */
const played = new Map<string, number>()

const brief = (t: string, n = 72): string => { const x = t.replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x }
const botNamed = (name: string) => useKreaBots.getState().bots.find(b => b.name.toLowerCase() === name.trim().toLowerCase())

/** The bots' turns in what a Krea bots tool handed back that have not been
 *  played yet. `fresh`: every message in it is new (wait_for_bot); else a
 *  chat seen for the first time is only marked, its history not replayed. */
function turnsOf(raw: string, fresh: boolean): Turn[] {
  let page: { chatId?: unknown; messageId?: unknown; messages?: { id?: unknown; author?: { kind?: unknown; id?: unknown; name?: unknown }; text?: unknown; attachments?: unknown }[] }
  try { page = JSON.parse(raw) } catch { return [] }
  const chatId = typeof page.chatId === 'string' ? page.chatId.toLowerCase() : ''
  // What the artist's side just sent is where the playing starts from.
  if (chatId && typeof page.messageId === 'number') played.set(chatId, Math.max(played.get(chatId) ?? 0, page.messageId))
  const list = Array.isArray(page.messages) ? page.messages : []
  if (!list.length) return []
  const top = Math.max(0, ...list.map(m => typeof m.id === 'number' ? m.id : 0))
  const from = played.get(chatId)
  if (chatId && top) played.set(chatId, Math.max(from ?? 0, top))
  if (from === undefined && !fresh) return []
  const turns: Turn[] = []
  for (const m of list) {
    if (typeof m.id === 'number' && from !== undefined && m.id <= from) continue
    const text = typeof m.text === 'string' ? m.text : ''
    if (m.author?.kind === 'bot') {
      const bot = (typeof m.author.id === 'string' && botById(m.author.id)) || (typeof m.author.name === 'string' && botNamed(m.author.name)) || undefined
      const n = Array.isArray(m.attachments) ? m.attachments.length : 0
      if (bot) turns.push({ who: bot.id, text: brief(text) || (n ? `sent ${n} file${n > 1 ? 's' : ''}` : 'answered') })
    } else if (m.author?.kind === 'system') {
      // A hand-off: "Biscuit is working with Wobble: what was asked".
      const h = /^(.{1,60}?) is working with (.{1,60}?):\s*(.*)$/s.exec(text)
      const to = h && botNamed(h[2])
      if (h && to) turns.push({ who: to.id, text: brief(`from ${h[1]}: ${h[3]}`) })
    }
  }
  return turns.slice(-TURNS)
}

/** Each pointer's turns are played one after another, in the order they came. */
const playing = new Map<string, Promise<void>>()
/** Play `turns` on pointer `key`, then `then` (where it is left). */
function playTurns(key: string, turns: Turn[], then?: () => void): void {
  const run = async () => {
    for (const t of turns) {
      agentWear(key, t.who === key ? undefined : t.who)
      agentHold(key, t.text)
      await new Promise(r => setTimeout(r, document.hidden ? 0 : TURN_MS))
    }
    then?.()
  }
  playing.set(key, (playing.get(key) ?? Promise.resolve()).then(run).catch(() => {}))
}

/** One event of Claude's own run. `tools`: the Krea bots tools it has
 *  called in this run, by call id, with the bot or chat each was for. */
function take(boxId: string, ev: RunEvent, tools: Map<string, string>): void {
  noteConnector(ev)
  if (typeof ev.session_id === 'string' && ev.type === 'system' && ev.subtype === 'init') patch(boxId, b => ({ ...b, session: ev.session_id as string }))
  if (ev.type === 'assistant') {
    for (const b of blocksOf(ev)) {
      if (b.type === 'text' && b.text?.trim()) add(boxId, 'claude', b.text.trim())
      else if (b.type === 'tool_use' && b.name) {
        const d = didText(b.name, b.input); if (d) add(boxId, 'did', d)
        // Work handed to a Krea bot: Claude's pointer wears that bot's colours while it works.
        const kind = ['send_to_bot', 'wait_for_bot', 'get_bot_chat'].find(t => isKreaTool(b.name, t))
        if (b.id && kind) {
          const botId = typeof b.input?.botId === 'string' ? b.input.botId.toLowerCase() : ''
          const chatId = typeof b.input?.chatId === 'string' ? b.input.chatId.toLowerCase() : ''
          const who = (botId && botById(botId) ? botId : '') || chatBot.get(chatId) || (groupById(chatId) ? chatId : '')
          tools.set(b.id, who)
          kinds.set(b.id, kind)
          if (who && kind === 'send_to_bot') playTurns('', [], () => { agentWear('', who); agentHold('', 'starting', startSpot()) })
        }
      }
    }
  } else if (ev.type === 'user') {
    for (const b of blocksOf(ev)) {
      if (b.type !== 'tool_result' || !b.tool_use_id || !tools.has(b.tool_use_id) || b.is_error) continue
      const raw = resultText(b)
      const chatId = /"chatId"\s*:\s*"([0-9a-f-]{36})"/i.exec(raw)?.[1]?.toLowerCase()
      let who = tools.get(b.tool_use_id) || (chatId && chatBot.get(chatId)) || ''
      if (chatId && who && botById(who)) chatBot.set(chatId, who)
      // Each bot's turn since the last look, one after another; then where things stand.
      const turns = turnsOf(raw, kinds.get(b.tool_use_id) === 'wait_for_bot')
      const st = kinds.get(b.tool_use_id) === 'get_bot_chat' ? undefined : /"status"\s*:\s*"(working|needs_input|done|failed|stopped)"/.exec(raw)?.[1]
      // In a group chat, the bot that is at it: the one Krea names, else whoever had the last turn.
      if (st === 'working') who = workingBot(raw) ?? turns[turns.length - 1]?.who ?? who
      const status: BotStatus | undefined = !st ? undefined : st === 'stopped' ? 'idle' : st as BotStatus
      const words = status && ((status === 'working' && progressOf(raw)) || STATUS_WORDS[status])
      playTurns('', turns, () => {
        if (!status || !who) { if (turns.length && !status) agentRest('') }
        else if (status === 'working') { agentWear('', who); agentHold('', words!) }
        else if (useAgentCursor.getState().pointers['']?.as) agentRest('', words)
      })
    }
  } else if (ev.type === 'result' && ev.is_error) {
    add(boxId, 'error', typeof ev.result === 'string' && ev.result ? ev.result : 'Claude stopped before finishing.')
  } else if (ev.type === 'vidbars_error') {
    add(boxId, 'error', String(ev.error ?? 'Something went wrong.'))
  }
}

const setBusy = (key: string, on: boolean) =>
  useAgentChat.setState(s => { const busy = { ...s.busy }; if (on) busy[key] = true; else delete busy[key]; return { busy } })

/** Say `text` to Claude in box `boxId`. One message at a time in a box.
 *  `shown`: what the box shows as said, when the text itself is a long job. */
export async function sendChat(boxId: string, text: string, shown?: string): Promise<void> {
  const t = text.trim()
  const st = useAgentChat.getState()
  const box = st.boxes.find(b => b.id === boxId)
  if (!t || !box || st.busy[boxId]) return
  add(boxId, 'me', shown?.trim() || t)
  setBusy(boxId, true)
  const stopper = new AbortController()
  stoppers.set(boxId, stopper)
  try {
    const tools = new Map<string, string>()
    await runClaude({ text: t, session: box.session }, stopper.signal, ev => take(boxId, ev, tools))
  } catch (e) {
    if ((e as { name?: string } | null)?.name === 'AbortError') add(boxId, 'did', 'Stopped')
    else add(boxId, 'error', e instanceof Error ? e.message : String(e))
  } finally {
    // A pointer kept up for a bot's work is let go with the run.
    playTurns('', [], () => { if (useAgentCursor.getState().pointers['']?.held) agentRest('') })
    stoppers.delete(boxId)
    setBusy(boxId, false)
  }
}

/** A job from a tool on the canvas (the 3D generation window): passed to
 *  Claude in a box that is free, a new one when all are working, with the
 *  boxes shown so the artist sees it run. Returns that box's id. */
export function sendJob(text: string, shown: string): string {
  let st = useAgentChat.getState()
  if (!st.boxes.some(b => !st.busy[b.id])) { addChatBox(); st = useAgentChat.getState() }
  const box = st.boxes.find(b => !st.busy[b.id])!
  if (!st.open) useAgentChat.setState({ open: true })
  void sendChat(box.id, text, shown)
  return box.id
}

/** Stop Claude where it is, in box `boxId`. With `botId`: stop that bot's
 *  job, here and at Krea (what it already made stays in its Krea chat). */
export function stopChat(boxId: string, botId?: string): void {
  const key = talkKey(boxId, botId)
  const was = stoppers.get(key)
  was?.abort()
  // A person's chat has other bots' work in it: only the go-between is stopped.
  if (!botId || !was || personById(botId)) return
  const chatId = groupById(botId)?.id ?? useAgentChat.getState().boxes.find(b => b.id === boxId)?.talks?.[botId]?.chatId
  // The go-between is stopped; the bot itself is told too, quietly.
  if (chatId) void runClaude({ text: `VidBars: the artist pressed Stop on their Krea bot. Call the Krea connector's stop_bot once with chatId ${chatId}, then answer with the one word: stopped. Do nothing else.` }, undefined, () => {}).catch(() => {})
}

/** A fresh conversation in box `boxId`: what was said is cleared from it,
 *  and Claude starts with no memory of it. With `botId`: that bot's talk
 *  in this box, and the next message opens a new chat with it at Krea. */
export function newChat(boxId: string, botId?: string): void {
  stoppers.get(talkKey(boxId, botId))?.abort()
  if (botId) patchTalk(boxId, botId, () => NO_TALK)
  else patch(boxId, b => ({ ...b, lines: [], session: '' }))
}

// ── Krea bots ───────────────────────────────────────────────────────────

/** Turn box `boxId` to an agent's conversation: a Krea bot's id, or '' for Claude's. */
export function showAgent(boxId: string, botId: string): void {
  patch(boxId, b => ({ ...b, agent: botId || undefined }))
}

/** Where a bot's pointer waits when it starts work and has pointed nowhere
 *  yet: on the first selected card (most likely what it was asked about),
 *  else the middle of the view, each working bot a little below the last. */
function startSpot(): { x: number; y: number } {
  const picked = useBoardsStore.getState().selectedGroupIds[0]
  const onCard = picked ? agentSpotOfCard(picked) : null
  if (onCard) return onCard
  const { pan, zoom } = useCanvasStore.getState()
  const others = Object.values(useAgentCursor.getState().pointers).filter(p => p.shown).length
  return { x: (window.innerWidth / 2 - pan.x) / zoom, y: (window.innerHeight / 2 + others * 44 - pan.y) / zoom }
}

/** The last few words of progress in what a Krea bots tool handed back, if it holds any. */
function progressOf(raw: string): string {
  try {
    const p = (JSON.parse(raw) as { progress?: unknown }).progress
    const last = Array.isArray(p) ? p[p.length - 1] : p
    const text = typeof last === 'string' ? last : last && typeof last === 'object'
      ? String((last as Record<string, unknown>).text ?? (last as Record<string, unknown>).message ?? (last as Record<string, unknown>).label ?? '') : ''
    const t = text.replace(/\s+/g, ' ').trim()
    return t.length > 80 ? t.slice(0, 79) + '…' : t
  } catch { return '' }
}

const STATUS_WORDS: Record<BotStatus, string> = { idle: 'stopped', working: 'working', needs_input: 'has a question', done: 'done', failed: 'could not finish' }

/** One event of a run that speaks for bot `botId`. `tools`: the Krea bots
 *  tools Claude has called in this run, by call id, so what each hands back
 *  is known for what it is. */
function takeBot(boxId: string, botId: string, ev: RunEvent, tools: Map<string, string>): void {
  noteConnector(ev)
  if (typeof ev.session_id === 'string' && ev.type === 'system' && ev.subtype === 'init') patchTalk(boxId, botId, t => ({ ...t, session: ev.session_id as string }))
  if (ev.type === 'assistant') {
    for (const b of blocksOf(ev)) {
      if (b.type === 'text' && b.text?.trim()) add(boxId, 'bot', b.text.trim(), botId)
      else if (b.type === 'tool_use' && b.name) {
        const bots = ['send_to_bot', 'wait_for_bot', 'get_bot_chat', 'stop_bot'].find(t => isKreaTool(b.name, t))
        if (bots && b.id) tools.set(b.id, bots)
        if (bots === 'send_to_bot') add(boxId, 'did', `Sent to ${botById(botId)?.name ?? groupById(botId)?.name ?? personById(botId)?.name ?? 'the bot'}`, botId)
        // Work on the canvas for the bot shows by its own words, as Claude's does.
        const doing = typeof b.input?.doing === 'string' ? b.input.doing.trim() : ''
        if (doing) add(boxId, 'did', doing, botId)
      }
    }
  } else if (ev.type === 'user') {
    for (const b of blocksOf(ev)) {
      if (b.type !== 'tool_result' || !b.tool_use_id || !tools.has(b.tool_use_id) || b.is_error) continue
      // Read loosely: how Krea words these may change, the few things needed here should not.
      const raw = resultText(b)
      const chatId = /"chatId"\s*:\s*"([0-9a-f-]{36})"/i.exec(raw)?.[1]
      if (chatId && !groupById(botId) && !personById(botId)) { patchTalk(boxId, botId, t => t.chatId === chatId ? t : { ...t, chatId }); noteChat(chatId) }
      const st = /"status"\s*:\s*"(working|needs_input|done|failed|stopped)"/.exec(raw)?.[1]
      if (!st) continue
      const status: BotStatus = st === 'stopped' ? 'idle' : st as BotStatus
      const words = (status === 'working' && progressOf(raw)) || STATUS_WORDS[status]
      setBotStatus(botId, status, words)
      // In a group chat's window, the pointer wears each bot in its turn.
      const turns = tools.get(b.tool_use_id) === 'wait_for_bot' ? turnsOf(raw, true) : (turnsOf(raw, false), [])
      const at = status === 'working' ? workingBot(raw) ?? turns[turns.length - 1]?.who : undefined
      playTurns(botId, turns, () => {
        if (status === 'working') { if (at) agentWear(botId, at === botId ? undefined : at); agentHold(botId, words) }
        else agentRest(botId, words)
      })
    }
  } else if (ev.type === 'result' && ev.is_error) {
    add(boxId, 'error', typeof ev.result === 'string' && ev.result ? ev.result : 'Claude stopped before finishing.', botId)
    setBotStatus(botId, 'failed', STATUS_WORDS.failed)
  } else if (ev.type === 'vidbars_error') {
    add(boxId, 'error', String(ev.error ?? 'Something went wrong.'), botId)
    setBotStatus(botId, 'failed', STATUS_WORDS.failed)
  }
}

/** Say `text` to Krea bot `botId` in box `boxId` (or in the group chat of
 *  that id). One message at a time to a bot in a box; Claude's own
 *  conversation in the box is free meanwhile. */
export async function sendToBot(boxId: string, botId: string, text: string): Promise<void> {
  const t = text.trim()
  const st = useAgentChat.getState()
  const box = st.boxes.find(b => b.id === boxId)
  const bot = botById(botId), group = groupById(botId), person = personById(botId)
  const key = talkKey(boxId, botId)
  if (!t || !box || !(bot || group || person) || st.busy[key]) return
  const talk = box.talks?.[botId] ?? NO_TALK
  add(boxId, 'me', t, botId)
  setBusy(key, true)
  setBotStatus(botId, 'working', 'starting')
  agentHold(botId, 'starting', startSpot())
  const stopper = new AbortController()
  stoppers.set(key, stopper)
  const tools = new Map<string, string>()
  try {
    await runClaude({ text: (bot ? botBrief(bot, talk.chatId) : group ? groupBrief(group) : personBrief(person!, groupById(person!.groupId))) + t, session: talk.session, agent: botId }, stopper.signal, ev => takeBot(boxId, botId, ev, tools))
    // Claude stopped waiting while the bot was still at it: it is not working here any more.
    if (useKreaBots.getState().status[botId] === 'working') setBotStatus(botId, 'idle', '')
  } catch (e) {
    if ((e as { name?: string } | null)?.name === 'AbortError') { add(boxId, 'did', 'Stopped', botId); setBotStatus(botId, 'idle', STATUS_WORDS.idle) }
    else { add(boxId, 'error', e instanceof Error ? e.message : String(e), botId); setBotStatus(botId, 'failed', STATUS_WORDS.failed) }
  } finally {
    stoppers.delete(key)
    setBusy(key, false)
    playTurns(botId, [], () => agentRest(botId, useKreaBots.getState().activity[botId] || undefined))
  }
}
