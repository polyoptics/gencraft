// agentCursor.ts — the agent's pointer (Brian 2026-11-18): while Claude
// works in VidBars through the connector (utils/agentDoor), a pointer of
// its own shows where it is working, with a little bubble saying a few
// words about what it is doing. It is drawn by VidBars
// (components/UI/AgentCursor): it is not the mouse, takes no presses and
// moves nothing.
//
// Where it points is kept in canvas units, so it stays on what it points at
// as the view moves. Not persisted.

import { shownFront } from './deckTree'
import { create } from 'zustand'
import { useBoardsStore } from '../store/boardsStore'
import { useCanvasStore } from '../store/canvasStore'
import { cardVisualRect } from '../hooks/useCardDecks'

export interface AgentPointer {
  /** On screen at all. */
  shown: boolean
  /** Where it points, canvas units. Null: the middle of the view. */
  at: { x: number; y: number } | null
  /** The few words in its bubble. */
  text: string
  /** On its way to a new spot: it glides. Otherwise it sits on its spot,
   *  riding along as the view moves. */
  gliding: boolean
  /** Kept on screen while its agent works (a Krea bot on a job), instead
   *  of leaving a few seconds after its last move. */
  held?: boolean
  /** Whose colours, name and face it wears, when not its own: Claude's
   *  pointer while a Krea bot works for Claude (Brian 2026-12-04: "to help
   *  sell the fact that the agents are working when Claude's mouse moves,
   *  we'll just change the colors and stuff on that"). A bot's, group
   *  chat's or person's id. */
  as?: string
}

interface AgentCursorState {
  /** One pointer for each agent at work: '' is Claude, a Krea bot goes by
   *  its id (Brian 2026-12-03: "a coloured pointer per working bot"). */
  pointers: Record<string, AgentPointer>
}

export const useAgentCursor = create<AgentCursorState>(() => ({ pointers: {} }))

/** How long the glide to a new spot takes (the component's transition). */
export const AGENT_GLIDE_MS = 420
/** How long it stays after the agent's last request. */
const LINGER_MS = 7000

const hide = new Map<string, ReturnType<typeof setTimeout>>()
const land = new Map<string, ReturnType<typeof setTimeout>>()

/** Whose pointer the next agentPoint moves: '' is Claude. Set as each
 *  request's bubble words are worked out (agentDoor's say), which is always
 *  the same breath as the pointing, so two agents at work never cross. */
let speaker = ''
export function agentSpeaker(key: string): void { speaker = key }

const blank: AgentPointer = { shown: false, at: null, text: '', gliding: false }
const put = (key: string, fn: (p: AgentPointer) => AgentPointer) =>
  useAgentCursor.setState(s => ({ pointers: { ...s.pointers, [key]: fn(s.pointers[key] ?? blank) } }))

function leaveLater(key: string): void {
  clearTimeout(hide.get(key))
  hide.set(key, setTimeout(() => {
    if (!useAgentCursor.getState().pointers[key]?.held) put(key, p => ({ ...p, shown: false }))
  }, LINGER_MS))
}

/** Point at a canvas spot (or keep the spot, with `at` left out) and say
 *  `text`. It leaves by itself a few seconds after the last call. `key`:
 *  whose pointer, when it is not the agent whose request is being done. */
export function agentPoint(text: string, at?: { x: number; y: number } | null, key: string = speaker): void {
  // Colours it wore for a bot are kept while it is on screen; coming back, it is itself again.
  put(key, p => ({ ...p, shown: true, text, at: at === undefined ? p.at : at, gliding: at !== undefined || p.gliding, as: p.shown ? p.as : undefined }))
  if (at !== undefined) {
    clearTimeout(land.get(key))
    land.set(key, setTimeout(() => put(key, p => ({ ...p, gliding: false })), AGENT_GLIDE_MS + 60))
  }
  leaveLater(key)
}

/** A bot at work: its pointer stays on screen saying `text` until agentRest.
 *  One that has not pointed anywhere yet starts at `at`. */
export function agentHold(key: string, text: string, at?: { x: number; y: number } | null): void {
  put(key, p => ({ ...p, shown: true, held: true, text, at: p.shown || p.at ? p.at : at ?? null }))
}

/** The bot is no longer working: its pointer says `text` and leaves in a few seconds. */
export function agentRest(key: string, text?: string): void {
  if (!useAgentCursor.getState().pointers[key]) return
  put(key, p => ({ ...p, held: false, text: text ?? p.text }))
  leaveLater(key)
}

/** Pointer `key` wears agent `as`'s colours, name and face; with none, its own again. */
export function agentWear(key: string, as?: string): void {
  const p = useAgentCursor.getState().pointers[key]
  if (p ? p.as !== as : !!as) put(key, x => ({ ...x, as }))
}

/** The spot on a card the pointer rests on: a little in from its top-left. */
export function agentSpotOfCard(id: string): { x: number; y: number } | null {
  const { groups, boards } = useBoardsStore.getState()
  // A card inside a closed deck is pointed at on the deck's front card.
  const at = groups.find(x => x.id === id)
  const g = at && shownFront(at, groups)
  const r = g && cardVisualRect(g, boards, useCanvasStore.getState().zoom)?.rect
  if (!r) return null
  return { x: r.left + (r.right - r.left) * 0.35, y: r.top + (r.bottom - r.top) * 0.4 }
}

/** Glide to `at` saying `text`, and wait for the glide when the pointer has
 *  somewhere to come from: what the agent makes appears where it arrived. */
export async function agentGlide(text: string, at: { x: number; y: number } | null): Promise<void> {
  const was = useAgentCursor.getState().pointers[speaker]
  agentPoint(text, at)
  // Nothing to watch in a window nobody is looking at.
  if (document.hidden) return
  await new Promise(r => setTimeout(r, was?.shown ? AGENT_GLIDE_MS : AGENT_GLIDE_MS + 120))
}
