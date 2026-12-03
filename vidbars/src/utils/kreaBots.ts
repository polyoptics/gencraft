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
import { blocksOf, resultText, runClaude } from './agentRun'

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

interface KreaBotsState {
  /** The artist's own first, then the workspace's. */
  bots: KreaBot[]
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

export const useKreaBots = create<KreaBotsState>(() => ({ bots: kept(), loading: false, error: '', status: {}, activity: {} }))

export const botById = (id: string): KreaBot | undefined => useKreaBots.getState().bots.find(b => b.id === id)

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
    '4. When it is done, bring every picture, movie, sound or 3D model it made onto the canvas as cards: deal_deck with the media and from: the card(s) it was made from, then bring_home, so the results sit in the deck behind their source card. With no source card, deal them where the pointer is.',
    `5. Give the bot's words back exactly as it wrote them, with any question it asks: no summary, nothing added, not in your own voice. One short line of your own only to say where its results were put, or that something went wrong. Your pointer in VidBars is ${bot.name}'s here: keep "doing" to what the bot is doing.]`,
    '',
    'The artist says:',
    '',
  ].join('\n')
}
