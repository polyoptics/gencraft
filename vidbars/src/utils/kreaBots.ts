// kreaBots.ts — the artist's Krea bots, as agents in the chat boxes (Brian
// 2026-12-03: "lets do it -- api later"). Krea bots are teammates kept at
// krea.ai/bots: each has a name, a role, a colour and a look, and makes
// pictures, video and other work when asked.
//
// They are reached through the Krea connector Claude Code already has, not
// the Krea API (that comes later): the list is fetched by one short run of
// Claude that calls the connector's list_bots, and the list it hands back
// is read straight from that run. Kept (localStorage) so the list is there
// without asking again; the ↻ in the chat box's side list asks afresh.

import { create } from 'zustand'
import { blocksOf, resultText, runClaude, type RunEvent } from './agentRun'

export interface KreaBot {
  id: string
  name: string
  role: string
  persona: string
  /** #rrggbb */
  color: string
  look: { texture?: string; eyes?: string; power?: string; seed?: number; design?: string }
  ownerName: string
  /** The artist's own bot; the others are shared with the workspace. */
  isOwner: boolean
}

/** idle: nothing asked of it. working: on a job. needs_input: it asked the
 *  artist something. done / failed: how its last job here ended. */
export type BotStatus = 'idle' | 'working' | 'needs_input' | 'done' | 'failed'

/** A group chat at Krea: several bots in one chat, a lead among them. They
 *  cannot be listed from outside, so the artist adds one by its link. */
export interface KreaGroup {
  /** The chat's id at Krea. */
  id: string
  name: string
}

/** How active a bot has been at Krea, as read from the chats VidBars knows of. */
export interface BotUse {
  /** Messages it wrote in those chats. */
  n: number
  /** When it last wrote one, ms. */
  last: number
}

/** A ranking of the bots by activity, as a bot at Krea gave it. */
export interface BotRank {
  /** Who gave it. */
  by: string
  /** When, ISO. */
  at: string
  /** Bot names, most active first. */
  names: string[]
  /** How many from the top stay on the main list. */
  top: number
}

function rankOf(v: unknown): BotRank | null {
  const r = v as Partial<BotRank> | null
  if (!r || !Array.isArray(r.names) || typeof r.at !== 'string') return null
  const names = r.names.filter((n): n is string => typeof n === 'string')
  return names.length ? { by: typeof r.by === 'string' ? r.by : '', at: r.at, names, top: typeof r.top === 'number' && r.top > 0 ? Math.round(r.top) : 8 } : null
}

interface KreaBotsState {
  /** The artist's own first, then the workspace's. */
  bots: KreaBot[]
  /** The group chats the artist has added. Kept. */
  groups: KreaGroup[]
  /** Each bot's activity at Krea, by bot id (Brian 2026-12-03: "collect
   *  that information from Krea, not from inside VidBars"). Kept. Krea
   *  gives no totals, so it is counted from the messages of the chats
   *  known here: the group chats added, and the bots' own chats opened here. */
  use: Record<string, BotUse>
  /** The bots ranked by a bot at Krea that was asked to (Brian 2026-12-03:
   *  "ask Biscuit to rank the bots' activity and then keep the top 6 or 8
   *  bots in one group and everybody else in another"). When there is one
   *  it decides the order, ahead of the counting above. Kept. */
  rank: BotRank | null
  /** How far each chat has been read, by chat id: its newest message counted. Kept. */
  seen: Record<string, number>
  /** The bots' own chats at Krea opened from here, by chat id. Kept. */
  chats: string[]
  /** The chats are being read for activity. */
  scanning: boolean
  /** The list of rarely used bots is open. Kept. */
  rareOpen: boolean
  /** The Krea connector was not there the last time Claude ran. */
  disconnected: boolean
  /** The list is being fetched. */
  loading: boolean
  /** Why the last fetch gave nothing. */
  error: string
  /** Each bot's state, by id. Not kept: a bot not named is idle. */
  status: Record<string, BotStatus>
  /** The few words on what a working bot is doing, by id. Not kept. */
  activity: Record<string, string>
}

const KEY = 'vidbars.kreaBots'

const str = (v: unknown) => typeof v === 'string' ? v : ''

/** One bot as the connector lists it → ours. Null: not a bot. */
function botOf(v: unknown): KreaBot | null {
  const b = v as Record<string, unknown> | null
  if (!b || typeof b.id !== 'string' || !/^[0-9a-f-]{8,64}$/i.test(b.id) || typeof b.name !== 'string') return null
  const look = (b.look && typeof b.look === 'object' ? b.look : {}) as Record<string, unknown>
  return {
    id: b.id, name: b.name.slice(0, 60), role: str(b.role).slice(0, 200), persona: str(b.persona).slice(0, 400),
    color: /^#[0-9a-f]{6}$/i.test(str(b.color)) ? str(b.color) : '#8f8a84',
    look: { texture: str(look.texture), eyes: str(look.eyes), power: str(look.power), seed: typeof look.seed === 'number' ? look.seed : 0, design: str(look.design) },
    ownerName: str((b.owner as { name?: unknown } | undefined)?.name),
    isOwner: b.isOwner === true,
  }
}

/** A list of bots out of whatever holds one: the artist's own first, the order otherwise as given. */
function botsOf(v: unknown): KreaBot[] {
  const list = Array.isArray(v) ? v : Array.isArray((v as { bots?: unknown } | null)?.bots) ? (v as { bots: unknown[] }).bots : []
  const bots = list.map(botOf).filter((b): b is KreaBot => !!b)
  return [...bots.filter(b => b.isOwner), ...bots.filter(b => !b.isOwner)]
}

function kept(): KreaBot[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null')
    return Array.isArray(v) ? v.filter((b: KreaBot) => b && typeof b.id === 'string' && typeof b.name === 'string' && b.look) : []
  } catch { return [] }
}

/** A group chat's colour, on its pointer and its window: several bots, so no one bot's. */
export const GROUP_COLOR = '#7c8cf8'

const MORE_KEY = 'vidbars.kreaBots.more'
type Kept = { groups: KreaGroup[]; use: Record<string, BotUse>; rank: BotRank | null; seen: Record<string, number>; chats: string[]; rareOpen: boolean }
function keptMore(): Kept {
  try {
    const v = JSON.parse(localStorage.getItem(MORE_KEY) || 'null') ?? {}
    // `act`, not the first version's `use`: that one counted use inside VidBars.
    return {
      groups: Array.isArray(v.groups) ? v.groups.filter((g: KreaGroup) => g && typeof g.id === 'string' && typeof g.name === 'string') : [],
      use: v.act && typeof v.act === 'object' ? Object.fromEntries(Object.entries(v.act as Record<string, BotUse>).filter(([, u]) => u && typeof u.n === 'number' && typeof u.last === 'number')) : {},
      rank: rankOf(v.rank),
      seen: v.seen && typeof v.seen === 'object' ? Object.fromEntries(Object.entries(v.seen as Record<string, number>).filter(([, n]) => typeof n === 'number')) : {},
      chats: Array.isArray(v.chats) ? v.chats.filter((c: unknown) => typeof c === 'string') : [],
      rareOpen: v.rareOpen === true,
    }
  } catch { return { groups: [], use: {}, rank: null, seen: {}, chats: [], rareOpen: false } }
}

export const useKreaBots = create<KreaBotsState>(() => ({ bots: kept(), ...keptMore(), scanning: false, disconnected: false, loading: false, error: '', status: {}, activity: {} }))

useKreaBots.subscribe((s, was) => {
  if (s.groups === was.groups && s.use === was.use && s.rank === was.rank && s.seen === was.seen && s.chats === was.chats && s.rareOpen === was.rareOpen) return
  try { localStorage.setItem(MORE_KEY, JSON.stringify({ groups: s.groups, act: s.use, rank: s.rank, seen: s.seen, chats: s.chats, rareOpen: s.rareOpen })) } catch { /* private window */ }
})

// The ranking that comes with VidBars (public/krea-rank.json: the last one a
// bot was asked for), taken when it is newer than the one kept here.
void fetch('/krea-rank.json').then(r => r.ok ? r.json() : null).then(v => {
  const rank = rankOf(v)
  const had = useKreaBots.getState().rank
  if (rank && (!had || rank.at > had.at)) useKreaBots.setState({ rank })
}).catch(() => { /* none: the counting decides */ })

export const botById = (id: string): KreaBot | undefined => useKreaBots.getState().bots.find(b => b.id === id)
export const groupById = (id: string): KreaGroup | undefined => useKreaBots.getState().groups.find(g => g.id === id)

// ── Order by activity at Krea ───────────────────────────────────────────

const DAY = 86_400_000
/** Active within this long: counts for more in the order. */
const FRESH_MS = 7 * DAY
/** Not active for this long (or ever): a bot goes on the rarely used list. */
const RARE_MS = 30 * DAY
/** How far back a chat is read the first time: this many calls of PAGE messages. */
const FIRST_PAGES = 6, PAGE = 50

/** How high a bot sits: the messages it wrote, and half as much again while it is freshly active. */
const score = (u: BotUse | undefined, now: number): number => !u ? 0 : u.n * (now - u.last < FRESH_MS ? 1.5 : 1)

/** The bots in the order they are listed: most active at Krea first (the
 *  artist's own ahead where it is even), and apart from them the rarely
 *  used ones. With nothing read from Krea yet, nobody is put away. */
export function botsByUse(bots: KreaBot[], use: Record<string, BotUse>, rank: BotRank | null = null, now = Date.now()): { main: KreaBot[]; rare: KreaBot[] } {
  // A ranking a bot gave decides: its top few stay, everybody else is put
  // away in its order (bots it did not name last). The artist's own stay.
  if (rank) {
    const place = (b: KreaBot) => { const i = rank.names.indexOf(b.name); return i < 0 ? rank.names.length : i }
    const ranked = bots.map((b, i) => ({ b, i, at: place(b) })).sort((x, y) => x.at - y.at || x.i - y.i)
    const stays = (x: { b: KreaBot; at: number }) => x.at < rank.top || x.b.isOwner
    return { main: ranked.filter(stays).map(x => x.b), rare: ranked.filter(x => !stays(x)).map(x => x.b) }
  }
  const sorted = bots.map((b, i) => ({ b, i, sc: score(use[b.id], now) }))
    .sort((x, y) => y.sc - x.sc || Number(y.b.isOwner) - Number(x.b.isOwner) || x.i - y.i).map(x => x.b)
  if (!Object.keys(use).length) return { main: sorted, rare: [] }
  // The artist's own bots are never put away.
  const isRare = (b: KreaBot) => !b.isOwner && !(use[b.id] && now - use[b.id].last < RARE_MS)
  return { main: sorted.filter(b => !isRare(b)), rare: sorted.filter(isRare) }
}

/** Open or close the list of rarely used bots. */
export function setRareOpen(on: boolean): void { useKreaBots.setState({ rareOpen: on }) }

/** A bot's own chat at Krea was opened from here: its activity is read from it too. */
export function noteChat(chatId: string): void {
  if (!useKreaBots.getState().chats.includes(chatId)) useKreaBots.setState(s => ({ chats: [...s.chats, chatId] }))
}

type ChatPage = {
  title?: unknown; kind?: unknown; leadBotId?: unknown; bots?: { id?: unknown; name?: unknown }[]
  messages?: { id?: unknown; createdAt?: unknown; author?: { kind?: unknown; id?: unknown } }[]
}

/** What a group chat is called here: its title at Krea, or (that being a
 *  long roll of everyone in it) its lead bot and how many are with it. */
function groupName(page: ChatPage): string {
  const title = typeof page.title === 'string' ? page.title.trim() : ''
  if (title && title.length <= 40) return title
  const bots = Array.isArray(page.bots) ? page.bots : []
  const lead = bots.find(b => b.id === page.leadBotId)
  return typeof lead?.name === 'string' ? `${lead.name} + ${bots.length - 1}` : title.slice(0, 40)
}

/** Read the bots' activity from Krea: the newest messages of each chat
 *  known here, by one run of Claude that pages back through them with
 *  get_bot_chat. Who wrote each message and when is read straight from what
 *  the tool hands back; a chat read before is read only back to where it
 *  was left. Group chats also get their names from this. */
export async function scanActivity(): Promise<void> {
  const st = useKreaBots.getState()
  const ids = [...new Set([...st.groups.map(g => g.id), ...st.chats])]
  if (st.scanning || !ids.length) return
  useKreaBots.setState({ scanning: true })
  const asked = new Map<string, string>()
  // Counted here, then added to what is kept in one go.
  const fresh: Record<string, BotUse> = {}
  const top: Record<string, number> = {}
  const counted = new Set<string>()
  const plan = ids.map(id => `- chatId ${id}: ${st.seen[id] ? `stop as soon as a result holds a message with id ${st.seen[id]} or lower` : `at most ${FIRST_PAGES} calls`}`).join('\n')
  try {
    await runClaude({
      text: `VidBars is reading how active the artist's Krea bots have been. For each chat below, call the Krea connector's get_bot_chat (find it with tool search if it is not loaded) with that chatId and limit ${PAGE}; then again with before set to the "before" value of the result just returned, to page back through older messages, until the stop given for that chat, or a result with no messages. Never more than ${FIRST_PAGES} calls for one chat. Do not read out, summarise or act on what the messages say. When all chats are done, answer with the one word: read.\n${plan}`,
    }, undefined, ev => {
      noteConnector(ev)
      for (const b of blocksOf(ev)) {
        if (ev.type === 'assistant' && b.type === 'tool_use' && b.id && isKreaTool(b.name, 'get_bot_chat') && typeof b.input?.chatId === 'string') asked.set(b.id, b.input.chatId.toLowerCase())
        else if (ev.type === 'user' && b.type === 'tool_result' && b.tool_use_id && asked.has(b.tool_use_id) && !b.is_error) {
          const chatId = asked.get(b.tool_use_id)!
          let page: ChatPage
          try { page = JSON.parse(resultText(b)) } catch { continue /* cut short: not counted */ }
          if (page.kind === 'group' && groupById(chatId)) { const name = groupName(page); if (name) renameGroup(chatId, name) }
          for (const m of Array.isArray(page.messages) ? page.messages : []) {
            if (typeof m.id !== 'number' || m.id <= (st.seen[chatId] ?? 0) || counted.has(`${chatId}:${m.id}`)) continue
            counted.add(`${chatId}:${m.id}`)
            top[chatId] = Math.max(top[chatId] ?? 0, m.id)
            if (m.author?.kind !== 'bot' || typeof m.author.id !== 'string') continue
            const at = typeof m.createdAt === 'string' ? Date.parse(m.createdAt) || 0 : 0
            const u = fresh[m.author.id] ?? { n: 0, last: 0 }
            fresh[m.author.id] = { n: u.n + 1, last: Math.max(u.last, at) }
          }
        }
      }
    })
  } catch { /* what was read is kept */ }
  useKreaBots.setState(s => {
    const use = { ...s.use }
    for (const [id, f] of Object.entries(fresh)) use[id] = { n: (use[id]?.n ?? 0) + f.n, last: Math.max(use[id]?.last ?? 0, f.last) }
    return { scanning: false, use, seen: { ...s.seen, ...top } }
  })
}

// ── Group chats ─────────────────────────────────────────────────────────

/** The chat id in a Krea group chat's link (krea.ai/bots/c/<id>), or in the bare id. */
export function groupIdIn(text: string): string | null {
  const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(text)
  return m ? m[1].toLowerCase() : null
}

/** Add a group chat by its link. It is listed at once under a plain name;
 *  reading its activity from Krea (scanActivity) also brings its name.
 *  Returns its id, or null when the text holds no chat. */
export function addGroup(link: string): string | null {
  const id = groupIdIn(link)
  if (!id) return null
  if (groupById(id)) return id
  useKreaBots.setState(s => ({ groups: [...s.groups, { id, name: 'Group chat' }] }))
  void scanActivity()
  return id
}

export function renameGroup(id: string, name: string): void {
  const n = name.replace(/\s+/g, ' ').trim().slice(0, 60)
  if (n) useKreaBots.setState(s => ({ groups: s.groups.map(g => g.id === id ? { ...g, name: n } : g) }))
}

/** Take a group chat off the list. The chat itself stays at Krea, and what was read of its activity is kept. */
export function removeGroup(id: string): void {
  useKreaBots.setState(s => ({ groups: s.groups.filter(g => g.id !== id) }))
}

/** Each run of Claude says which connectors it started with: whether Krea's was among them. */
export function noteConnector(ev: RunEvent): void {
  if (ev.type !== 'system' || ev.subtype !== 'init' || !Array.isArray(ev.mcp_servers)) return
  const krea = (ev.mcp_servers as { name?: string; status?: string }[]).filter(m => /krea/i.test(m?.name ?? ''))
  if (krea.length) useKreaBots.setState({ disconnected: !krea.some(m => m.status === 'connected') })
}

/** A bot's state changed, and (with `activity`) the words on what it is doing. */
export function setBotStatus(id: string, status: BotStatus, activity?: string): void {
  useKreaBots.setState(s => ({
    status: { ...s.status, [id]: status },
    activity: activity === undefined ? s.activity : { ...s.activity, [id]: activity },
  }))
}

/** Is this one of the Krea connector's tools named `tool`? The connector's
 *  name has changed its letter case before, so it is not matched exactly. */
export const isKreaTool = (name: string | undefined, tool: string): boolean =>
  !!name && new RegExp(`^mcp__(claude_ai_)?krea__${tool}$`, 'i').test(name)

/** Fetch the list of bots from Krea: one short run of Claude that calls the
 *  connector's list_bots. The list is read from what the tool handed back. */
export async function loadBots(): Promise<void> {
  if (useKreaBots.getState().loading) return
  useKreaBots.setState({ loading: true, error: '' })
  const asked = new Set<string>()
  let found: KreaBot[] | null = null
  let said = '', error = ''
  try {
    await runClaude({
      text: 'VidBars is filling its list of the artist\'s Krea bots. Call the Krea connector\'s list_bots tool once (find it with tool search if it is not loaded), then answer with the one word: listed. Do nothing else. If there is no Krea connector, answer with the one line: no Krea connector.',
    }, undefined, ev => {
      noteConnector(ev)
      for (const b of blocksOf(ev)) {
        if (ev.type === 'assistant' && b.type === 'tool_use' && b.id && isKreaTool(b.name, 'list_bots')) asked.add(b.id)
        else if (ev.type === 'assistant' && b.type === 'text' && b.text) said += b.text
        else if (ev.type === 'user' && b.type === 'tool_result' && b.tool_use_id && asked.has(b.tool_use_id) && !b.is_error) {
          try { const got = botsOf(JSON.parse(resultText(b))); if (got.length) found = got } catch { /* not the list */ }
        }
      }
      if (ev.type === 'vidbars_error') error = String(ev.error ?? '')
      else if (ev.type === 'result' && ev.is_error) error = typeof ev.result === 'string' && ev.result ? ev.result : 'Claude stopped before finishing.'
    })
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  if (found) {
    useKreaBots.setState({ bots: found, loading: false, error: '' })
    try { localStorage.setItem(KEY, JSON.stringify(found)) } catch { /* private window */ }
  } else {
    useKreaBots.setState({ loading: false, error: error || (/no krea connector/i.test(said) ? 'Claude has no Krea connector on this computer.' : 'Krea did not list any bots.') })
  }
}

/** What Claude is told when the artist speaks to a bot: Claude is the
 *  go-between. It goes ahead of the artist's own words, every time. */
export function botBrief(bot: KreaBot, chatId: string | undefined): string {
  return [
    `[VidBars: the artist is talking to their Krea bot "${bot.name}" in that bot's own chat panel. You are the go-between, not the one spoken to. Bot id: ${bot.id}.${chatId ? ` Its Krea chat with the artist: chatId ${chatId}.` : ' No Krea chat with it yet.'}`,
    `1. Pass the artist's words below to the bot as they are, with the Krea connector's send_to_bot: ${chatId ? `chatId ${chatId}` : `botId ${bot.id} to open the chat, and the chatId it gives from then on`}. If the bot is waiting on a question, send them as its answer (questionId).`,
    '2. The bot only knows what is sent. When the artist means cards ("this card", "these": usually the selected cards), read them and send what matters: words in the message, and each picture as an attachment (VidBars get_card_media, then Krea get_upload_url, then VidBars send_file, and attach the file it gives).',
    '3. Wait for the bot with wait_for_bot (the cursor, timeoutSeconds 50), again and again while it is still working.',
    '4. When it is done, bring every picture, movie, sound or 3D model it made onto the canvas as cards: deal_deck with the media and from: the card(s) it was made from, then bring_home, so the results sit in the deck behind their source card. With no source card, deal them where the pointer is. Krea\'s links to what was made stop working after about five minutes: bring them in at once, and fetch a link afresh (Krea read_files) if it has gone stale.',
    `5. Give the bot's words back exactly as it wrote them, with any question it asks: no summary, nothing added, not in your own voice. One short line of your own only to say where its results were put, or that something went wrong. Your pointer in VidBars is ${bot.name}'s here: keep "doing" to what the bot is doing.]`,
    '',
    'The artist says:',
    '',
  ].join('\n')
}

/** What Claude is told when the artist speaks in a Krea group chat: as
 *  botBrief, with the whole group answering. */
export function groupBrief(group: KreaGroup): string {
  return [
    `[VidBars: the artist is talking in their Krea group chat "${group.name}" (several bots in one chat), in that chat's own panel. You are the go-between, not the one spoken to. chatId ${group.id}.`,
    `1. Pass the artist's words below to the chat as they are, with the Krea connector's send_to_bot and chatId ${group.id}. They go to the chat's lead bot unless they name another with @Name: leave any @Name as written. If a bot is waiting on a question, send them as its answer (questionId).`,
    '2. The bots only know what is sent. When the artist means cards ("this card", "these": usually the selected cards), read them and send what matters: words in the message, and each picture as an attachment (VidBars get_card_media, then Krea get_upload_url, then VidBars send_file, and attach the file it gives).',
    '3. Wait with wait_for_bot (the cursor, timeoutSeconds 50), again and again while any bot in the chat is still working.',
    '4. When they are done, bring every picture, movie, sound or 3D model they made onto the canvas as cards: deal_deck with the media and from: the card(s) it was made from, then bring_home, so the results sit in the deck behind their source card. With no source card, deal them where the pointer is. Krea\'s links to what was made stop working after about five minutes: bring them in at once, and fetch a link afresh (Krea read_files) if it has gone stale.',
    '5. Give every bot\'s words back exactly as it wrote them, in the order they came, each message starting with that bot\'s name in bold and a colon (**Name:**), with any question asked: no summary, nothing added, not in your own voice. One short line of your own only to say where results were put, or that something went wrong. Your pointer in VidBars is this chat\'s here: start "doing" with the name of the bot at work.]',
    '',
    'The artist says:',
    '',
  ].join('\n')
}
