import React from 'react'
import { useCanvasStore } from '../../store/canvasStore'
import { AGENT_GLIDE_MS, useAgentCursor, type AgentPointer } from '../../utils/agentCursor'
import { GROUP_COLOR, PERSON_COLOR, useKreaBots, type KreaBot } from '../../utils/kreaBots'
import { BotFace } from './AgentChat'
import { isTilted, screenOf, useTiltStore } from '../../store/tiltStore'

const COLOR = '#d97757'

/** Words on a colour: white, or near-black where the colour is light. */
const inkOn = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16)
  return (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) > 150 ? '#16171c' : '#fff'
}

/** The pointers of the agents at work (utils/agentCursor): Claude's, and
 *  one for each Krea bot on a job, in that bot's colour with its name. */
export const AgentCursor: React.FC = () => {
  const pointers = useAgentCursor(s => s.pointers)
  const bots = useKreaBots(s => s.bots)
  const groups = useKreaBots(s => s.groups)
  const people = useKreaBots(s => s.people)
  return <>{Object.entries(pointers).map(([key, p]) => {
    // Its own agent, or the one whose colours it wears (Claude's, while a bot works for Claude).
    const who = key || p.as || ''
    const bot = who ? bots.find(b => b.id === who) : undefined
    const group = who && !bot ? groups.find(g => g.id === who) : undefined
    const person = who && !bot && !group ? people.find(x => x.id === who) : undefined
    return <Pointer key={key} p={p} bot={bot} name={bot?.name ?? group?.name ?? person?.name ?? (key ? 'Krea bot' : 'Claude')} color={bot?.color ?? (group ? GROUP_COLOR : person ? PERSON_COLOR : COLOR)} />
  })}</>
}

/** One agent's pointer and its bubble. Fixed over everything, takes no
 *  presses. It glides between the spots it is sent to; while the view
 *  itself is being moved it rides along without lag. */
const Pointer: React.FC<{ p: AgentPointer; name: string; color: string; bot?: KreaBot }> = ({ p, name, color, bot }) => {
  const { shown, at, text, gliding } = p
  const ink = inkOn(color)
  const pan = useCanvasStore(s => s.pan)
  const zoom = useCanvasStore(s => s.zoom)
  // The view tilted into 3D: the spot is on the ground, drawn where the tilt puts it.
  const tilt = useTiltStore(s => s.tilt), spin = useTiltStore(s => s.spin), yaw = useTiltStore(s => s.yaw)
  const shiftX = useTiltStore(s => s.shiftX), shiftY = useTiltStore(s => s.shiftY)
  // Kept mounted a moment after it leaves, so it fades instead of vanishing.
  const [mounted, setMounted] = React.useState(false)
  React.useEffect(() => {
    if (shown) { setMounted(true); return }
    const t = setTimeout(() => setMounted(false), 400)
    return () => clearTimeout(t)
  }, [shown])
  if (!shown && !mounted) return null

  const W = window.innerWidth, H = window.innerHeight
  let raw = at ? { x: pan.x + at.x * zoom, y: pan.y + at.y * zoom } : { x: W / 2, y: H / 2 }
  if (at && isTilted({ tilt, yaw })) {
    const r = document.querySelector('[data-tilt-stage="world"]')?.parentElement?.getBoundingClientRect()
    if (r) {
      const mx = r.left + r.width / 2, my = r.top + r.height / 2
      const p = screenOf({ x: raw.x - mx, y: raw.y - my }, { tilt, spin, yaw, shiftX, shiftY })
      // Behind the eye: it waits at the bottom edge, nearest the ground.
      raw = p ? { x: mx + p.x, y: my + p.y } : { x: raw.x, y: H }
    }
  }
  // What it points at may be out of view: it waits at the nearest edge.
  const x = Math.max(12, Math.min(W - 40, raw.x))
  const y = Math.max(12, Math.min(H - 60, raw.y))
  // The bubble sits right of the pointer, or left of it near the right edge.
  const flip = x > W - 300
  return (
    <div data-agent-cursor style={{
      position: 'fixed', left: 0, top: 0, zIndex: 9999, pointerEvents: 'none',
      transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)`,
      transition: !gliding ? 'opacity 300ms' : `transform ${AGENT_GLIDE_MS}ms cubic-bezier(.2,.7,.2,1), opacity 300ms`,
      opacity: shown ? 1 : 0,
    }}>
      <svg width="22" height="22" viewBox="0 0 22 22" style={{ display: 'block', filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.6))' }}>
        <path d="M2 2 L2 17 L6.5 13 L9.5 20 L12.5 18.7 L9.6 12 L15.5 12 Z" fill={color} stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" />
      </svg>
      <div data-agent-bubble style={{
        position: 'absolute', top: 18, ...(flip ? { right: 4 } : { left: 16 }),
        maxWidth: 260, width: 'max-content', padding: '4px 9px', borderRadius: 9,
        background: color, color: ink, fontSize: 12, lineHeight: 1.3, fontWeight: 600,
        boxShadow: '0 2px 8px rgba(0,0,0,0.45)', whiteSpace: 'normal', overflowWrap: 'anywhere',
      }}>
        {bot && <span style={{ display: 'inline-block', verticalAlign: -4, marginRight: 5 }}><BotFace bot={bot} /></span>}
        <span style={{ opacity: 0.8, fontWeight: 500 }}>{name}</span>{text ? ` · ${text}` : ''}
      </div>
    </div>
  )
}
