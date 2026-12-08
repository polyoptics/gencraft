// tiltStore.ts — the canvas TILT: Alt+drag tips the flat canvas back into
// a ground plane seen in perspective, and model cards stand their model up
// above the card (components/Canvas/TiltLayer).
//
// Tilt is a way of LOOKING, not a place you edit: every hit zone, drag and
// drop on the canvas assumes the flat view, so while tilted the TiltLayer
// owns the pointer (pan, zoom, Alt+drag) and editing waits for flat again.
// Not persisted: a reload always opens flat.
//
// One projection, used by the CSS that tilts the DOM layers AND the three.js
// camera that draws the models over them, so the two line up exactly:
// camera at distance TILT_PERSPECTIVE in front of the host's centre,
// plane rotated rotateX(tilt) rotateZ(spin) about that centre.

import { useCallback } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { DEFAULT_LOOK, wireColor, setWireColor, type ModelShade } from '../three/modelLook'
import { createDebouncedIDBStorage } from '../utils/debouncedIDBStorage'
import { markMoving } from '../utils/rasterSettle'

/** CSS perspective distance (px) — also the three.js camera distance —
 *  as it always was: what the 3D view has until a lens is typed. */
export const TILT_PERSPECTIVE = 1200
/** The 3D view's lens (Brian 2026-11-18: a typed focal length, and an
 *  easy way to a near-flat view). A focal length in mm on a 36 mm wide
 *  frame, the frame being the view's width: the eye stands mm / 36 view
 *  widths off the screen. What is at the screen's own distance (what the
 *  view turns about) keeps its size as the lens changes; near and far
 *  draw in or spread round it. */
export const LENS_MM_MIN = 10, LENS_MM_MAX = 2000
/** The lens Ortho looks through: so long that near and far are all but
 *  the same size. */
export const ORTHO_MM = LENS_MM_MAX
const LENS_KEY = 'vidbars.tiltLens'
function readLens(): number | null {
  try {
    const v = parseFloat(localStorage.getItem(LENS_KEY) ?? '')
    return Number.isFinite(v) ? Math.max(LENS_MM_MIN, Math.min(LENS_MM_MAX, v)) : null
  } catch { return null }
}
/** The eye's distance to the screen now (px): TILT_PERSPECTIVE until a
 *  lens is typed or Ortho is on. Everything that draws or reads the 3D
 *  view takes it from here (tiltP), so the CSS, the three.js camera and
 *  the pointer agree. */
const perspOf = (mm: number | null, ortho: boolean, viewW: number) =>
  ortho ? ORTHO_MM / 36 * viewW : mm === null ? TILT_PERSPECTIVE : mm / 36 * viewW
/** (The view's width until it is measured: see setViewW.) */
const VIEW_W0 = 1600
let perspNow = perspOf(readLens(), false, VIEW_W0)
export const tiltP = () => perspNow
/** The lens the view has, in mm, typed or not. */
export const lensMmOf = (s: { lensMm: number | null; viewW: number }) => s.lensMm ?? TILT_PERSPECTIVE * 36 / s.viewW
/** Just short of edge-on: the plane can be seen from the side (Brian
 *  2026-10-30), never from below. Exactly 90 has no ground under the cursor. */
export const TILT_MAX = 89
/** How far it tips on past edge-on, looking up from low down, when what
 *  it turns about is up off the ground (see setView). */
export const TILT_LOOK_UP = 150
/** Straight up from underneath (see setView `under`): just short of it,
 *  as TILT_MAX is of edge-on. */
export const TILT_UNDER = 180 - 0.05
/** How near the ground the eye comes (px): where it is at TILT_MAX with
 *  the view turning about a point on the ground. */
const eyeMin = () => perspNow * Math.cos(TILT_MAX * Math.PI / 180)
/** How high over the ground the eye is (px) for this view. */
function eyeHeight(tiltDeg: number, yawDeg: number, shiftX: number, shiftY: number) {
  const t = tiltDeg * Math.PI / 180, b = yawDeg * Math.PI / 180
  // n·eye, n = (sin b, -sin t cos b, cos t cos b) (unprojectTilt), eye = (-shift, P).
  return -Math.sin(b) * shiftX + Math.sin(t) * Math.cos(b) * shiftY + Math.cos(t) * Math.cos(b) * perspNow
}
/** Let go below this and the view eases the rest of the way to flat — tilting back up to top-down is the way home. */
export const TILT_SNAP = 10
/** How far the view can tip upward past flat. */
export const TILT_UP = 45
/** Tipped back this far a sideways drag still only swings, degrees: near
 *  top-down a turn of the ground would just twist the picture on screen. */
const SWING_TO = 20
/** Tipped back this far it has become pure turntable, degrees. */
const TURNTABLE_AT = 32
const smooth01 = (k: number) => { const c = Math.max(0, Math.min(1, k)); return c * c * (3 - 2 * c) }
/** 0 near flat or tipped up, where a sideways drag swings the view; 1 tipped
 *  back, where it turns the ground about its normal. Between, a blend. */
export function turntableShare(tilt: number): number {
  return smooth01((tilt - SWING_TO) / (TURNTABLE_AT - SWING_TO))
}
/** How far the ground can be turned at this tilt: not at all top-down, so
 *  coming back up to top-down always arrives untwisted. Tipped up past flat
 *  the same, so the turntable works there too (Brian 2026-11-04). */
const spinRoom = (tilt: number) => 180 * smooth01(Math.abs(tilt) / SWING_TO)

/** The key light on the models, set in the Light panel. Angles in degrees,
 *  in the plane's frame: azimuth round the card, elevation up from it. */
export interface TiltLight {
  azimuth: number
  elevation: number
  /** Key light strength. */
  power: number
  /** Reflections from the studio environment (what makes highlights). */
  env: number
  /** The light turns with the turntable, so a model keeps its lit side. */
  spin: boolean
  /** The same light across everything raised (Brian 2026-10-30): how
   *  dark the shadows it casts on the canvas are, 0-1, and how strong the
   *  highlight it puts on card and tile faces is, 0-1. */
  shadows: number
  sheen: number
  /** Soft (blurred) shadow edges; off = crisp (Brian 2026-10-30). */
  soft: boolean
}
export const DEFAULT_LIGHT: TiltLight = { azimuth: -40, elevation: 45, power: 3, env: 0.35, spin: false, shadows: 0.45, sheen: 0.5, soft: false }

interface TiltStore {
  /** Degrees the plane is tipped back; 0 = flat, below 0 tipped the other
   *  way, down to -TILT_UP. */
  tilt: number
  /** Degrees the plane is turned about its normal. */
  spin: number
  /** Degrees the view is swung round the screen's vertical: the sideways
   *  look, with no pole at flat. 0 is the tilt as it always was. */
  yaw: number
  /** The camera moved in its own view plane (Maya's pan, Alt+middle), in
   *  screen px: the whole tilted view slides, nothing on it moves. */
  shiftX: number
  shiftY: number
  /** The flat point (px from the host centre) the view turns about, held
   *  where it is on screen: what an Alt-twist peek started over
   *  (utils/peek). Null: the middle of the screen. */
  pivot: Pivot | null
  setPivot: (pivot: Pivot | null) => void
  /** How models are drawn: see three/modelLook.ts. */
  texture: boolean
  shade: ModelShade
  wire: boolean
  /** The wireframe's colour (three/modelLook wireColor). */
  wireColor: string
  light: TiltLight
  /** Models turn slowly on their card. */
  turn: boolean
  /** A model turned by hand (Alt-drag) rolls back to how it stood. Off,
   *  it stays where it is left (Brian 2026-11-07: turn it, then draw on it). */
  settle: boolean
  setSettle: (on: boolean) => void
  /** A back wall on each model card with its file name and size. */
  walls: boolean
  /** A person beside each model, for scale. */
  figure: boolean
  /** A wheel zoom easing in, not yet the canvas zoom (TiltGlide). */
  glide: TiltGlide | null
  setGlide: (g: TiltGlide | null) => void
  /** Console mode: the loop strip's cards stand up off the tray on their
   *  bottom edges, like a machine's panels; off = they lie in it. Kept
   *  across reloads. */
  console: boolean
  setConsole: (on: boolean) => void
  /** `under`: on past edge-on to underneath, looking up through the
   *  ground (the view cube's BT). Once under, it stays free there until
   *  it is brought back up over the ground. */
  setView: (tilt: number, spin: number, yaw?: number, under?: boolean) => void
  setShift: (x: number, y: number) => void
  setTexture: (on: boolean) => void
  setShade: (shade: ModelShade) => void
  setWire: (on: boolean) => void
  setWireColor: (c: string) => void
  setLight: (patch: Partial<TiltLight>) => void
  setTurn: (on: boolean) => void
  setWalls: (on: boolean) => void
  setFigure: (on: boolean) => void
  /** Ease back to the flat view. */
  flatten: () => void
  /** Locked into 3D (Brian 2026-11-07): a free camera that never settles
   *  back to the flat view. It can look straight down, turn any way and
   *  fly up (dolly out), and the models stay standing. Off, the camera
   *  rules are exactly as they were. Its own on/off toggle in the 3D view. */
  lock3d: boolean
  setLock3d: (on: boolean) => void
  /** The lens typed for the 3D view, mm (see LENS_MM_MIN). Null: none
   *  typed, the view as it always was. Kept across reloads. */
  lensMm: number | null
  setLensMm: (mm: number | null) => void
  /** Ortho: the view through a very long lens (ORTHO_MM), near-flat. Its
   *  own on/off; the typed lens is kept for when it goes off. */
  ortho: boolean
  setOrtho: (on: boolean) => void
  /** The view's width, px (the lens's frame). */
  viewW: number
  setViewW: (w: number) => void
  /** The eye's distance to the screen, px: tiltP(), here so that what
   *  draws the view hears it change. */
  persp: number
}

/** Locked into 3D, the camera tips no closer to flat than this (degrees):
 *  looking straight down still counts as the 3D view. */
export const LOCK_MIN_TILT = 0.05

/** What the view turns about: a ground point (flat px from the host
 *  centre), or with `z` a point that far up off the ground (px toward the
 *  eye: a framed model's middle). */
export type Pivot = { x: number; y: number; z?: number }

let flattenRaf: number | null = null
const CONSOLE_KEY = 'vidbars.tiltConsole'
function readConsole(): boolean {
  try { return localStorage.getItem(CONSOLE_KEY) === '1' } catch { return false }
}

export const useTiltStore = create<TiltStore>()((set, get) => ({
  tilt: 0,
  spin: 0,
  yaw: 0,
  shiftX: 0,
  shiftY: 0,
  pivot: null,
  setPivot: pivot => set({ pivot }),
  texture: true,
  shade: DEFAULT_LOOK.shade,
  wire: false,
  wireColor: wireColor(),
  light: DEFAULT_LIGHT,
  turn: true,
  settle: true,
  setSettle: settle => set({ settle }),
  walls: true,
  figure: false,
  glide: null,
  setGlide: glide => set({ glide }),
  console: readConsole(),
  setConsole: on => { set({ console: on }); try { localStorage.setItem(CONSOLE_KEY, on ? '1' : '0') } catch { /* private window */ } },
  setView: (tilt, spin, yaw = get().yaw, under = false) => {
    if (flattenRaf !== null) { cancelAnimationFrame(flattenRaf); flattenRaf = null }
    // Orbit about what is in the middle of the screen (or the pivot): the
    // ground point there stays there as the view turns or tips.
    const keep = keeping(get())
    const locked = get().lock3d
    // Turning about a point up off the ground (zoomed in on a model, the
    // view slid up it), edge-on left the eye as high as that point: it
    // could not come down to look at it from low (Brian 2026-11-13: "my
    // camera can't move down anymore"). It tips on past edge-on, looking
    // up, as far as keeps the eye over the ground.
    const g0 = get()
    if (!under && g0.tilt > TILT_MAX && eyeHeight(g0.tilt, g0.yaw, g0.shiftX, g0.shiftY) < eyeMin() - 0.01) under = true
    if (tilt > TILT_MAX && !under) {
      const yawNow = yaw
      const high = (t: number) => {
        const sh = keep ? shiftKeeping(keep.g, t, spin, yawNow, keep.at) : get()
        return eyeHeight(t, yawNow, sh.shiftX, sh.shiftY) >= eyeMin()
      }
      const want = Math.min(TILT_LOOK_UP, tilt)
      if (!high(TILT_MAX)) tilt = TILT_MAX
      else if (high(want)) tilt = want
      else {
        let lo = TILT_MAX, hi = want
        for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (high(mid)) lo = mid; else hi = mid }
        tilt = lo
      }
    }
    tilt = Math.max(locked ? LOCK_MIN_TILT : -TILT_UP, Math.min(under ? TILT_UNDER : TILT_LOOK_UP, tilt))
    // Tipped back any swing eases out: with the ground standing under models,
    // a swing would lean it, which reads as the camera rolling.
    const room = TILT_MAX * (1 - turntableShare(tilt))
    yaw = Math.max(-room, Math.min(room, yaw))
    const turn = ((spin % 360) + 540) % 360 - 180, turnRoom = locked ? 180 : spinRoom(tilt)
    spin = Math.max(-turnRoom, Math.min(turnRoom, turn))
    set({ tilt, spin, yaw, ...(keep ? shiftKeeping(keep.g, tilt, spin, yaw, keep.at) : {}) })
  },
  setShift: (shiftX, shiftY) => set({ shiftX, shiftY }),
  setTexture: texture => set({ texture }),
  setShade: shade => set({ shade }),
  setWire: wire => set({ wire }),
  setWireColor: c => { setWireColor(c); set({ wireColor: wireColor() }) },
  setLight: patch => set(s => ({ light: { ...s.light, ...patch } })),
  setTurn: turn => set({ turn }),
  setWalls: walls => set({ walls }),
  setFigure: figure => set({ figure }),
  lock3d: false,
  setLock3d: lock3d => set({ lock3d }),
  lensMm: readLens(),
  setLensMm: mm => {
    const lensMm = mm === null ? null : Math.max(LENS_MM_MIN, Math.min(LENS_MM_MAX, mm))
    try { if (lensMm === null) localStorage.removeItem(LENS_KEY); else localStorage.setItem(LENS_KEY, String(lensMm)) } catch { /* private window */ }
    // A lens typed is the lens wanted: Ortho lets go.
    relens(set, get, { lensMm, ortho: false })
  },
  ortho: false,
  setOrtho: ortho => relens(set, get, { ortho }),
  viewW: VIEW_W0,
  setViewW: viewW => { if (viewW > 0 && viewW !== get().viewW) relens(set, get, { viewW }) },
  persp: perspNow,
  flatten: () => {
    if (flattenRaf !== null) cancelAnimationFrame(flattenRaf)
    const { tilt: t0, spin: s0raw, yaw: y0 } = get()
    // Unwind the spin the short way round.
    const s0 = ((s0raw % 360) + 540) % 360 - 180
    // What is in the middle of the screen stays there all the way down, so
    // the flat view lands exactly where you were looking (Brian 2026-10-30).
    // With a pivot, it stays put instead, so a peek lands back exactly.
    // (A raised pivot is kept by the ground point under it: the model it
    // was the middle of lies down on the way.)
    const g0 = get()
    // (No pivot: the ground in the middle of the screen, or, with none
    // there, the ground under what the view turns about.)
    const kept = keeping({ ...g0, pivot: g0.pivot && { x: g0.pivot.x, y: g0.pivot.y } })
    const keep = { g: (!g0.pivot && centreGround(g0)) || { x: kept.g.x, y: kept.g.y }, at: kept.at }
    const start = performance.now()
    const tick = () => {
      const t = Math.min(1, (performance.now() - start) / 320)
      const k = 1 - Math.pow(1 - t, 3)
      // Flat, the camera's sideways move is a plain slide of the canvas,
      // which TiltLayer then hands to the canvas pan.
      const tilt = t < 1 ? t0 * (1 - k) : 0, spin = t < 1 ? s0 * (1 - k) : 0, yaw = t < 1 ? y0 * (1 - k) : 0
      if (t >= 1) flattenRaf = null
      set({ tilt, spin, yaw, ...(keep ? shiftKeeping(keep.g, tilt, spin, yaw, keep.at) : {}) })
      if (t >= 1) set({ pivot: null })
      if (t < 1) flattenRaf = requestAnimationFrame(tick)
    }
    flattenRaf = requestAnimationFrame(tick)
  },
}))

/** Change the lens (or the view it is a lens on): what the view turns
 *  about stays where it is on screen. */
function relens(set: (p: Partial<TiltStore>) => void, get: () => TiltStore, patch: Partial<Pick<TiltStore, 'lensMm' | 'ortho' | 'viewW'>>) {
  const s = { ...get(), ...patch }
  const persp = perspOf(s.lensMm, s.ortho, s.viewW)
  if (persp === perspNow) { set(patch); return }
  const keep = isTilted(s) ? keeping(get()) : null
  perspNow = persp
  set({ ...patch, persp, ...(keep ? shiftKeeping(keep.g, s.tilt, s.spin, s.yaw, keep.at) : {}) })
}

/** How far off the flat view the camera is, by either axis, in degrees. */
export const offFlat = (s: { tilt: number; yaw: number }) => Math.max(Math.abs(s.tilt), Math.abs(s.yaw))
/** How far tipped back things stand up for, in degrees: models out of their
 *  cards, cards off the console. Only tipped back, and less as the view swings
 *  sideways, so swung round the faces lie flat for the layers behind them. */
export const standTilt = (s: { tilt: number; yaw: number }) => {
  const k = Math.min(1, Math.abs(s.yaw) / 35)
  return Math.max(0, s.tilt) * (1 - k * k * (3 - 2 * k))
}
/** How far what stands up in the tilted view is up, 0..1: rising over the
 *  first degrees of tipping back and lying down again over the last, eased
 *  at both ends — the same as a project cabinet and a console's cards
 *  (TiltLayer, CONSOLE.from to FADE_TILT), so all of them rise together. */
export const standRise = (s: { tilt: number; yaw: number }) => {
  const x = Math.max(0, Math.min(1, (standTilt(s) - 4) / (15 - 4)))
  return x * x * (3 - 2 * x)
}
/** Is the camera off the flat view at all? */
export const isTilted = (s: { tilt: number; yaw: number }) => offFlat(s) > 0.01

/** The ground point (flat px from the host centre) drawn at the middle of
 *  the screen, or null when the middle shows sky. */
function centreGround(s: { tilt: number; spin: number; yaw: number; shiftX: number; shiftY: number }) {
  return unprojectTilt(0, 0, s.tilt, s.spin, s.shiftX, s.shiftY, 0, Infinity, s.yaw)
}
/** Point `g` (on the ground, or `g.z` up off it) turned into view space:
 *  q = Rx(tilt)·Ry(yaw)·Rz(spin)·g. */
function viewPoint(g: Pivot, tiltDeg: number, spinDeg: number, yawDeg: number) {
  const t = tiltDeg * Math.PI / 180, s = spinDeg * Math.PI / 180, b = yawDeg * Math.PI / 180
  const h = g.z ?? 0
  const x1 = g.x * Math.cos(s) - g.y * Math.sin(s)
  const y1 = g.x * Math.sin(s) + g.y * Math.cos(s)
  const z1 = -x1 * Math.sin(b) + h * Math.cos(b)
  return { x: x1 * Math.cos(b) + h * Math.sin(b), y: y1 * Math.cos(t) - z1 * Math.sin(t), z: y1 * Math.sin(t) + z1 * Math.cos(t) }
}
/** The camera shift that puts ground point `g` at screen point `at` (px from
 *  the middle; default the middle) for this tilt and spin — unprojectTilt
 *  run backwards: the point at q is drawn at (q + shift)·P/(P - q.z). Flat,
 *  it is just at - g. */
export function shiftKeeping(g: Pivot, tiltDeg: number, spinDeg: number, yawDeg: number, at = { x: 0, y: 0 }) {
  const q = viewPoint(g, tiltDeg, spinDeg, yawDeg)
  const k = (perspNow - q.z) / perspNow
  return { shiftX: at.x * k - q.x, shiftY: at.y * k - q.y }
}
/** How small point `g` is drawn for its distance: 1 at the screen's own
 *  distance, less nearer the eye (drawn bigger), more beyond. */
export function depthShare(g: Pivot, tiltDeg: number, spinDeg: number, yawDeg: number) {
  return (perspNow - viewPoint(g, tiltDeg, spinDeg, yawDeg).z) / perspNow
}
/** Where ground point `g` is drawn now, px from the screen's middle; null
 *  when it is behind the eye. */
export function screenOf(g: Pivot, s: { tilt: number; spin: number; yaw: number; shiftX: number; shiftY: number }) {
  const q = viewPoint(g, s.tilt, s.spin, s.yaw)
  const k = (perspNow - q.z) / perspNow
  return k > 0.05 ? { x: (q.x + s.shiftX) / k, y: (q.y + s.shiftY) / k } : null
}
/** What a turn of the view keeps still: the pivot where it is drawn, else
 *  the ground point at the middle of the screen. */
function keeping(s: { tilt: number; spin: number; yaw: number; shiftX: number; shiftY: number; pivot: Pivot | null }) {
  const at = s.pivot && screenOf(s.pivot, s)
  if (s.pivot && at) return { g: s.pivot, at }
  return { g: centrePoint(s), at: { x: 0, y: 0 } }
}
/** How far beyond the screen's own distance the floor still counts as
 *  looked at, in eye distances of the default lens: the floor under the
 *  middle of the screen is "the spot" (the fade circle's middle, tilt/
 *  TiltModels viewNow) only out to here. Further, or with the middle of
 *  the screen at or over the horizon, the view is looking PAST the floor. */
export const LOOK_FAR = 0.6
/** How much of a wheel click is a WALK along the floor, 0..1 (the rest
 *  zooms): from how far the view is tipped off straight-down ALONE, so it
 *  is the same at every distance and every slide of the view. None up to
 *  WALK_FROM degrees, all of it from WALK_FULL, eased between. */
export const WALK_FROM = 45, WALK_FULL = 85
export function walkShare(s: { tilt: number; yaw: number }): number {
  if (!isTilted(s)) return 0
  const t = s.tilt * Math.PI / 180, b = s.yaw * Math.PI / 180
  const off = Math.acos(Math.max(-1, Math.min(1, Math.abs(Math.cos(t) * Math.cos(b))))) * 180 / Math.PI
  const x = Math.max(0, Math.min(1, (off - WALK_FROM) / (WALK_FULL - WALK_FROM)))
  return x * x * (3 - 2 * x)
}
/** The way forward along the floor, flat px (a unit step away from the
 *  eye): what walking moves along. */
export function floorForward(s: { tilt: number; yaw: number; spin: number }): { x: number; y: number } {
  const t = s.tilt * Math.PI / 180, b = s.yaw * Math.PI / 180, sp = s.spin * Math.PI / 180
  // A floor point (x0, y1), turned as drawn, is y1 sin t - x0 sin b cos t
  // toward the eye: forward is straight down that slope.
  let x0 = Math.sin(b) * Math.cos(t), y1 = -Math.sin(t)
  const m = Math.hypot(x0, y1)
  if (m < 1e-6) return { x: 0, y: -1 }
  x0 /= m; y1 /= m
  return { x: x0 * Math.cos(sp) + y1 * Math.sin(sp), y: -x0 * Math.sin(sp) + y1 * Math.cos(sp) }
}
/** What the view turns about with no pivot set: the point in the middle
 *  of the screen, as far off as the screen itself (where a framed thing
 *  sits, and where the ground is until the view is slid). It used to be
 *  the ground point under the middle of the screen: seen from low down, a
 *  small slide of the view up or down sent that point far off along the
 *  ground, and the next turn swung the whole view about it (Brian
 *  2026-11-12). Now a slide carries the point with it across the view, up
 *  off the ground or under it, as Maya's does. */
export function centrePoint(s: { tilt: number; spin: number; yaw: number; shiftX: number; shiftY: number }): Pivot {
  const t = s.tilt * Math.PI / 180, b = s.yaw * Math.PI / 180, sp = s.spin * Math.PI / 180
  const ct = Math.cos(t), st = Math.sin(t), cb = Math.cos(b), sb = Math.sin(b)
  // View point (-shift, 0), back in plane coordinates with its height:
  // Rz(-s)·Ry(-b)·Rx(-t)·q.
  const qx = -s.shiftX, qy = -s.shiftY
  const y1 = qy * ct, z1 = -qy * st
  const x0 = qx * cb - z1 * sb, z0 = qx * sb + z1 * cb
  const cs = Math.cos(sp), ss = Math.sin(sp)
  return { x: x0 * cs + y1 * ss, y: -x0 * ss + y1 * cs, z: z0 }
}

/** The CSS transform for a tilted layer whose box is the canvas host and
 *  whose transform-origin is its centre. 'none' when flat, so the flat view
 *  is byte-for-byte what it was before tilt existed (no containing block
 *  for fixed children, no stacking context). */
export function tiltCss(tilt: number, spin: number, shiftX = 0, shiftY = 0, glide: TiltGlide | null = null, yaw = 0): string {
  if (!glide && !isTilted({ tilt, yaw }) && Math.abs(spin) < 0.01 && Math.abs(shiftX) + Math.abs(shiftY) < 0.01) return 'none'
  // The shift comes before the perspective: it moves the camera sideways,
  // so near and far slide alike on screen, as in Maya.
  const base = `perspective(${perspNow}px) translate(${shiftX}px, ${shiftY}px) rotateX(${tilt}deg) rotateY(${yaw}deg) rotateZ(${spin}deg)`
  // A wheel zoom in progress: the plane scaled about the zoom point, on the
  // compositor, until the zoom settles into the canvas zoom (see TiltGlide).
  return glide ? `${base} translate(${glide.x}px, ${glide.y}px) scale3d(${glide.k}, ${glide.k}, ${glide.k}) translate(${-glide.x}px, ${-glide.y}px)` : base
}

/** A tilted wheel zoom on its way: the plane drawn `k` times bigger about
 *  (x, y) (flat px from the host centre) without touching the canvas zoom.
 *  Each wheel click used to change the canvas zoom, so every card was
 *  painted again at every click (Brian 2026-10-31). Now the clicks ease the
 *  scale on the already-painted plane, and the canvas zoom takes it in one
 *  go once the wheel rests: one crisp repaint at the end. */
export interface TiltGlide { k: number; x: number; y: number }

/** How far off the plane is still pressed, as a multiple of the eye's
 *  distance to the screen (what is there shows 1/TILT_FAR its size). Just
 *  under the horizon a pixel of mouse is thousands of flat px: a card
 *  dragged up there was flung off out of sight and came back, and let go
 *  there it landed far away (Brian 2026-10-30). Past this it is sky. */
export const TILT_FAR = 16
/** How far off the plane is still DRAWN, the same measure: the board runs
 *  on towards the horizon instead of being cut off part way there. */
export const TILT_DRAW_FAR = 200

/** Where a point on SCREEN (px from the host centre) lands on the tilted
 *  plane, in FLAT px from the centre — i.e. the flat-view point now drawn
 *  under it. Null above the horizon, or past `far` (see TILT_FAR). */
export function unprojectTilt(sx: number, sy: number, tiltDeg: number, spinDeg: number, shiftX = 0, shiftY = 0, height = 0, far = Infinity, yawDeg = useTiltStore.getState().yaw): { x: number; y: number } | null {
  const P = perspNow
  const t = tiltDeg * Math.PI / 180, s = spinDeg * Math.PI / 180
  const ct = Math.cos(t), st = Math.sin(t)
  const b = yawDeg * Math.PI / 180, cb = Math.cos(b), sb = Math.sin(b)
  // Undo the shift by moving the eye instead: the ray from (-shift, P)
  // through (screen - shift, 0) meets the plane n·p = 0,
  // n = Rx(t)·Ry(b)·(0,0,1) = (sin b, -sin t cos b, cos t cos b): swung first
  // and tipped after, so the canvas's own up stays upright on the screen.
  const nx = sb, ny = -st * cb, nz = ct * cb
  const denom = -nx * sx - ny * sy + P * nz
  if (denom <= 1e-3) return null
  // `height`: a plane that far above the canvas (a lifted tile's face).
  const lam = (-nx * shiftX - ny * shiftY + P * nz - height) / denom
  // (`far` is by the eye's own distance as it always was: through a long
  // lens or Ortho the eye is far back, and counted in its distances the
  // limit let a press near edge-on reach ground a hundred times further
  // off, where a pixel is thousands of flat px again.)
  if (lam <= 0 || (lam - 1) * Math.max(P, TILT_PERSPECTIVE) > (far - 1) * TILT_PERSPECTIVE) return null
  const qx = -shiftX + lam * sx, qy = -shiftY + lam * sy, qz = P - lam * P
  // Back into plane coordinates: Rz(-s)·Ry(-b)·Rx(-t)·q.
  const y1 = qy * ct + qz * st, z1 = -qy * st + qz * ct
  const x0 = qx * cb - z1 * sb
  const cs = Math.cos(s), ss = Math.sin(s)
  return { x: x0 * cs + y1 * ss, y: -x0 * ss + y1 * cs }
}

/** Keep a tilt stage element's transform in step with the store, straight
 *  on the element: the transform changes every frame of a tilt, and going
 *  through React would re-render the whole canvas each time. An `inner`
 *  stage sits inside another and tips with it: it only takes the marks. */
export function bindTiltStage(el: HTMLElement, inner = false): () => void {
  let last = ''
  const apply = (s: { tilt: number; spin: number; yaw: number; shiftX: number; shiftY: number; glide: TiltGlide | null }) => {
    const t = tiltCss(s.tilt, s.spin, s.shiftX, s.shiftY, s.glide, s.yaw)
    if (t === last) return
    last = t
    if (!inner) {
      el.style.transform = t
      markMoving(el)
    }
    if (t === 'none') el.removeAttribute('data-tilted')
    else el.setAttribute('data-tilted', '')
  }
  apply(useTiltStore.getState())
  return useTiltStore.subscribe(apply)
}

/** Callback ref for a tilt stage — see bindTiltStage. */
export function useTiltStage(inner = false) {
  return useCallback((el: HTMLDivElement | null) => (el ? bindTiltStage(el, inner) : undefined), [inner])
}

/** The box the screen-space layer overlay (App's TiltStage: cards, block and
 *  board headers) is drawn into. It is inside the world tilt stage, so
 *  tilted, the cards and the tiles are one 3D space: what stands in front
 *  hides what is behind it, whichever layer either is in. As two stages
 *  side by side, the browser painted the whole overlay over the whole
 *  world, and a leaning effect card showed the cards behind it through
 *  itself (Brian 2026-11-01). */
export const useTiltOverlayHost = create<{ el: HTMLElement | null; set: (el: HTMLElement | null) => void }>(set => ({
  el: null,
  set: el => set({ el }),
}))

/** Model units per metre, set by sizing the person beside a model in the
 *  tilted view. Keyed by the model's url, so every card showing the same
 *  file shares its scale. Absent: guessed (see three/tiltScene). */
interface ModelScaleStore {
  unitsPerMetre: Record<string, number>
  setUnitsPerMetre: (url: string, u: number) => void
  /** How big a model stands on its card in the tilted view, × the fit to
   *  the card. Keyed by the card or tile ('card:<id>' / 'node:<id>'), set
   *  by dragging the model up or down. Absent: 1. */
  sizeOf: Record<string, number>
  setSize: (key: string, k: number) => void
  /** How big a model stands in a 3D set (Brian 2026-11-10): its own, so
   *  sizing it there leaves its size on its card alone. Same keys. Absent:
   *  as on its card (sizeOf), which is how sets laid out before this
   *  kept theirs. */
  setSizeOf: Record<string, number>
  setSetSize: (key: string, k: number) => void
  /** How a model stands turned on its card (a quaternion), kept: set by
   *  turning it with Alt-drag while it stands on a 3D area (Brian
   *  2026-11-08: lay out a scene). Same keys as sizeOf. Absent: upright. */
  poseOf: Record<string, [number, number, number, number]>
  setPose: (key: string, q: [number, number, number, number] | null) => void
  /** A model's colour (Brian 2026-11-08), over its own: '#rrggbb'. Same
   *  keys. Absent: as it came. */
  tintOf: Record<string, string>
  setTint: (key: string, color: string | null) => void
  /** Where a model stands in its 3D area's scene (Brian 2026-11-09: off
   *  its card, up in the air): its middle-foot from the area's top-left,
   *  and its height off the ground, canvas units. Same keys. Absent: on
   *  its card (or, docked at the side, just inside the area). */
  placeOf: Record<string, ScenePlace>
  setPlace: (key: string, p: ScenePlace | null) => void
  /** A model stretched along its own axes (the scale handles' axis boxes,
   *  Brian 2026-11-09): [x, y, z] × its size. Same keys. Absent: 1, 1, 1. */
  stretchOf: Record<string, [number, number, number]>
  setStretch: (key: string, v: [number, number, number] | null) => void
  /** How high a model floats over its card (Brian 2026-11-10: the lift
   *  handle on a regular model card, not in a 3D scene), canvas units off
   *  the card's face. Same keys. Absent: sitting on its card. */
  floatOf: Record<string, number>
  setFloat: (key: string, h: number | null) => void
  /** A model squared up (Brian 2026-11-18: one that came in facing the
   *  wrong way, or lying down): quarter turns and a mirror, kept with the
   *  model's FILE (by its url, as unitsPerMetre is), so it shows the same
   *  on every card, deck, 3D set and Viewer that model is on
   *  (three/modelQuarter). Absent: as it came. */
  quarterOf: Record<string, ModelQuarter>
  setQuarter: (url: string, q: ModelQuarter | null) => void
  /** How a 3D model is turned in the side view (Brian 2026-11-23: Alt
   *  swung sideways over a 3D model card, the 3D models lift off their
   *  cards facing out of them; "if a user has to set that model view angle
   *  manually, then they do"): quarter turns of its own, used by that view
   *  alone, kept with the model's FILE (by its url). Absent: its front
   *  faces out of the card, its top to the card's top. */
  sideOf: Record<string, ModelQuarter>
  setSide: (url: string, q: ModelQuarter | null) => void
  /** How far off its card a 3D model's middle is in the side view (Brian
   *  2026-11-23: "they need to have their own depth as well ... If I set
   *  that in that view, that stays with that view"), canvas units, by card
   *  or tile as floatOf is. The tilted view's lift (floatOf) is its own
   *  and neither changes the other. Absent: just clear of the card. */
  sideFloatOf: Record<string, number>
  setSideFloat: (key: string, h: number | null) => void
  /** Back as it came (Brian 2026-11-09: Reset): no place, turn, size or
   *  stretch of its own. */
  resetModel: (key: string) => void
  /** A camera's lens (Brian 2026-11-09): focal length, frame shape and how
   *  far ahead its focal point is. Same keys. Absent: CAMERA_LENS. */
  lensOf: Record<string, CameraLens>
  setLens: (key: string, l: Partial<CameraLens> | null) => void
  /** The view a model's piece is drawn from (Brian 2026-11-12: "use this
   *  view for its piece"): in the flat view a model placed in a 3D set
   *  shows as a picture of its shape (utils/scenePieces). Same keys.
   *  Absent: from straight above, turning with the model. */
  pieceOf: Record<string, PieceView>
  setPiece: (key: string, v: PieceView | null) => void
}

/** A view a model's piece is drawn from, kept as it was when it was set:
 *  `q` turns the model (as it stood, about its middle) into the picture
 *  (x right, y up, z to the eye); `foot` is where its foot lies from its
 *  middle in that picture, for each half of its height. Such a piece
 *  stays upright, as a token; one from above turns with its model. */
export interface PieceView { q: [number, number, number, number]; foot: [number, number] }

/** How a model is squared up: `q` a turn made of quarter turns, about the
 *  middle of its floor; `mirror` flipped left to right first; `free` a
 *  turn by hand on top of those (the rotate handles on a 3D model on its
 *  own card, Brian 2026-12-08: "those would all be like default offsets
 *  ... The same way, kind of flipping the view with the bottom buttons
 *  turns the model"); `stretch` its size along its own axes, [x, y, z]
 *  (the scale handles' axis boxes there, Brian 2026-12-08: "The whole
 *  point of scale is to have non-uniform scale"). */
export interface ModelQuarter { q: [number, number, number, number]; mirror?: boolean; free?: [number, number, number, number]; stretch?: [number, number, number] }

export interface ScenePlace { dx: number; dy: number; h: number }
/** A camera primitive's lens: `mm` focal length (on a 36 mm wide frame),
 *  `aspect` the frame's width over height, `focus` how far ahead its focal
 *  point is, in camera lengths (it grows with the camera). */
export interface CameraLens {
  mm: number; aspect: number; focus: number
  /** How big its view shape (the yellow lines out to its frame) is drawn,
   *  as a part of the way to its focal point, 0–1 (Brian 2026-11-12: far
   *  focused, it got massive). Drawing only: what it sees is the same.
   *  Absent: all the way. */
  view?: number
  /** Its target shown in the 3D view: the yellow ball on its focal point
   *  (dragged to aim it) and the line out to it (Brian 2026-11-12: an
   *  on/off for the selected camera). Off hides them only; it still looks
   *  and focuses there. Absent: shown. */
  target?: boolean
}
export const CAMERA_LENS: CameraLens = { mm: 35, aspect: 16 / 9, focus: 4 }

export const useModelScaleStore = create<ModelScaleStore>()(persist(set => ({
  unitsPerMetre: {},
  setUnitsPerMetre: (url, u) => set(s => ({ unitsPerMetre: { ...s.unitsPerMetre, [url]: u } })),
  sizeOf: {},
  setSize: (key, k) => set(s => ({ sizeOf: { ...s.sizeOf, [key]: k } })),
  setSizeOf: {},
  setSetSize: (key, k) => set(s => ({ setSizeOf: { ...s.setSizeOf, [key]: k } })),
  poseOf: {},
  setPose: (key, q) => set(s => {
    const poseOf = { ...s.poseOf }
    if (q) poseOf[key] = q; else delete poseOf[key]
    return { poseOf }
  }),
  stretchOf: {},
  setStretch: (key, v) => set(s => {
    const stretchOf = { ...s.stretchOf }
    if (v) stretchOf[key] = v; else delete stretchOf[key]
    return { stretchOf }
  }),
  floatOf: {},
  setFloat: (key, h) => set(s => {
    const floatOf = { ...s.floatOf }
    if (h) floatOf[key] = h; else delete floatOf[key]
    return { floatOf }
  }),
  quarterOf: {},
  setQuarter: (url, q) => set(s => {
    const quarterOf = { ...s.quarterOf }
    if (q) quarterOf[url] = q; else delete quarterOf[url]
    return { quarterOf }
  }),
  sideOf: {},
  setSide: (url, q) => set(s => {
    const sideOf = { ...s.sideOf }
    if (q) sideOf[url] = q; else delete sideOf[url]
    return { sideOf }
  }),
  sideFloatOf: {},
  setSideFloat: (key, h) => set(s => {
    const sideFloatOf = { ...s.sideFloatOf }
    if (h === null) delete sideFloatOf[key]; else sideFloatOf[key] = h
    return { sideFloatOf }
  }),
  placeOf: {},
  resetModel: key => set(s => {
    const drop = <T,>(m: Record<string, T>) => { const o = { ...m }; delete o[key]; return o }
    // Its size in the set goes; its size on its card stays (one sized in
    // a set before the two were kept apart has only the one: that goes).
    return { placeOf: drop(s.placeOf), poseOf: drop(s.poseOf), setSizeOf: drop(s.setSizeOf), sizeOf: s.setSizeOf[key] === undefined ? drop(s.sizeOf) : s.sizeOf, stretchOf: drop(s.stretchOf), floatOf: drop(s.floatOf) }
  }),
  setPlace: (key, p) => set(s => {
    const placeOf = { ...s.placeOf }
    if (p) placeOf[key] = p; else delete placeOf[key]
    return { placeOf }
  }),
  lensOf: {},
  setLens: (key, l) => set(s => {
    const lensOf = { ...s.lensOf }
    if (l) lensOf[key] = { ...CAMERA_LENS, ...s.lensOf[key], ...l }; else delete lensOf[key]
    return { lensOf }
  }),
  tintOf: {},
  setTint: (key, color) => set(s => {
    const tintOf = { ...s.tintOf }
    if (color) tintOf[key] = color; else delete tintOf[key]
    return { tintOf }
  }),
  pieceOf: {},
  setPiece: (key, v) => set(s => {
    const pieceOf = { ...s.pieceOf }
    if (v) pieceOf[key] = v; else delete pieceOf[key]
    return { pieceOf }
  }),
}), {
  name: 'vidbars-model-scale',
  partialize: s => ({ unitsPerMetre: s.unitsPerMetre, sizeOf: s.sizeOf, setSizeOf: s.setSizeOf, poseOf: s.poseOf, tintOf: s.tintOf, placeOf: s.placeOf, stretchOf: s.stretchOf, lensOf: s.lensOf, floatOf: s.floatOf, pieceOf: s.pieceOf, quarterOf: s.quarterOf, sideOf: s.sideOf, sideFloatOf: s.sideFloatOf }),
  storage: createDebouncedIDBStorage(400),
}))
