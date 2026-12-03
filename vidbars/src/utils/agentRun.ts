// agentRun.ts — one run of Claude Code through the dev server
// (/api/agent-chat, vite.config.ts): the words go in, and what Claude prints
// comes back one event a line. The chat boxes (utils/agentChat) and the
// list of Krea bots (utils/kreaBots) both talk through here.

export type RunEvent = Record<string, unknown>

/** Say `text` to Claude and hand each event it prints to `onEvent`.
 *  `session`: the conversation carried on. `agent`: a Krea bot's id, when
 *  the run speaks for that bot (its own pointer moves, not Claude's).
 *  Throws when the run could not start; an abort throws AbortError. */
export async function runClaude(
  body: { text: string; session?: string; agent?: string },
  signal: AbortSignal | undefined,
  onEvent: (ev: RunEvent) => void,
): Promise<void> {
  const res = await fetch('/api/agent-chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-VidBars-Agent': '1' },
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok || !res.body) throw new Error(res.status === 404 ? 'VidBars needs a restart before the chat box can talk to Claude.' : `The chat could not start (${res.status}).`)
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let ev: RunEvent
      try { ev = JSON.parse(line) } catch { continue /* not an event */ }
      onEvent(ev)
    }
  }
}

type Block = { type: string; text?: string; name?: string; id?: string; input?: Record<string, unknown>; tool_use_id?: string; content?: unknown; is_error?: boolean }

/** The parts of what Claude said or was handed back in one event. */
export const blocksOf = (ev: RunEvent): Block[] => {
  const c = (ev.message as { content?: unknown } | undefined)?.content
  return Array.isArray(c) ? c as Block[] : []
}

/** What a tool gave back, as text. */
export function resultText(b: Block): string {
  if (typeof b.content === 'string') return b.content
  if (Array.isArray(b.content)) return (b.content as { type?: string; text?: string }[]).map(p => typeof p?.text === 'string' ? p.text : '').join('')
  return ''
}
