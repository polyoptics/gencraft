// lookRender.cjs — the standalone look renderer.
//
// A program of its own (its own Electron, no window anyone sees): VidBars does not have to be open for shots
// that are on disk to be drawn through their looks (Brian 2026-12-15). The look mixer writes a job
// (lookRenderStore.cjs: the shots, each with the look it wears) and starts this; from then on it reads the
// job from disk, draws, and writes what it makes to disk:
//
//   draw   every frame of every moving shot through its look, at the mixer's own size, kept as JPEG files the
//          mixer plays (lookRenderStore frames/). What is already there is not drawn again: a job taken up
//          after a stop, a crash or a reboot goes on from the frame it had reached.
//   bake   every shot at full size as a movie with its sound (Pictures\VidBars Effects), and with `film`,
//          those joined in order into one film (Videos\VidBars Movies).
//
// The drawing is the look mixer's own code, not a copy of it: hidden pages (src/render/lookRenderPage.ts) run
// the same runChain over the same drawing tools (sketchWorker.cjs), so a frame made here is the frame the
// mixer would have made, and the tools' drawings are shared with it through their cache.
//
// What it does that drawing inside the app could not:
//   - Two shots at a time ("hands": each a page and drawing workers of its own), one if the GPU runs out.
//   - A watchdog. A drawing that stops making progress is ENDED (its worker killed), the shot is set aside
//     as stuck, the other shots go on, and it is tried again after them, with more patience each time, three
//     times in all. One stuck shot never holds the film (2026-12-14: a stuck full-size drawing of one shot
//     held every other shot for the night).
//   - It restarts where it stopped. Frames are files, written whole or not at all.
//
//   electron electron/lookRender.cjs      draws every open job, then quits
//
// One renderer at a time (they share the GPU): a second one started while this runs quits at once.

const { app, BrowserWindow, ipcMain } = require('electron')
const { spawn, execFile, execFileSync } = require('child_process')
const fs = require('fs')
const net = require('net')
const http = require('http')
const path = require('path')
const crypto = require('crypto')
const store = require('./lookRenderStore.cjs')
const sk = require('./sketchWorker.cjs')

const APP_DIR = path.resolve(__dirname, '..')
const PUBLIC_DIR = path.join(APP_DIR, 'public')
const WIN = process.platform === 'win32'
const num = (name, d) => (Number.isFinite(Number(process.env[name])) && process.env[name] !== '' && process.env[name] != null ? Number(process.env[name]) : d)

/** Shots drawn side by side. */
const HANDS = Math.max(1, Math.min(4, num('VIDBARS_RENDER_HANDS', 2)))
/** How often a shot is tried before it is given up on. */
const MAX_TRIES = 3
/** A drawing whose folder has had nothing written to it for this long is stuck. */
const QUIET_MS = num('VIDBARS_RENDER_QUIET_MS', 12 * 60_000)
/** How often that folder is looked at (well within QUIET_MS, or a drawing that is moving reads as quiet). */
const LOOK_MS = Math.min(60_000, QUIET_MS / 4)
/** A drawing is stuck, whatever it writes, after this long plus PER_FRAME_MS for every frame (at 1400 px). */
const BASE_MS = num('VIDBARS_RENDER_BASE_MS', 15 * 60_000)
const PER_FRAME_MS = num('VIDBARS_RENDER_FRAME_MS', 20_000)
/** A single picture's drawing (a still) is stuck after this long. */
const STILL_MS = num('VIDBARS_RENDER_STILL_MS', 10 * 60_000)
/** A page that neither draws nor hands back a frame for this long is stuck. */
const PAGE_MS = num('VIDBARS_RENDER_PAGE_MS', 5 * 60_000)

app.setName('VidBars Render')
// No window is ever shown: nothing here may wait for one to be looked at.
for (const s of ['disable-renderer-backgrounding', 'disable-background-timer-throttling', 'disable-backgrounding-occluded-windows']) app.commandLine.appendSwitch(s)
// (VIDBARS_RENDER_SWITCHES: "a,b=c" for a machine with no GPU or display, where it is tested.)
for (const s of (process.env.VIDBARS_RENDER_SWITCHES || '').split(',').filter(Boolean)) {
  const [k, v] = s.split(/=(.*)/s)
  app.commandLine.appendSwitch(k, v)
}

const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ── Its own dev server (vite.render.config.ts): the app's code and files, with VidBars closed ─────────────
let vite = null
let ORIGIN = ''

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer()
  s.on('error', reject)
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
})
const ping = url => new Promise(resolve => {
  const req = http.get(url, res => { res.resume(); resolve(res.statusCode === 200) })
  req.on('error', () => resolve(false))
  req.setTimeout(1500, () => { req.destroy(); resolve(false) })
})

async function startServer() {
  const bin = path.join(APP_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
  // With the system's Node, as VidBars starts its own; failing that, this Electron as Node.
  const ways = [
    port => spawn('node', [bin, '--config', 'vite.render.config.ts', '--port', String(port), '--strictPort'], { cwd: APP_DIR, windowsHide: true, stdio: 'ignore', env: { ...process.env, VIDBARS_RENDER_PID: String(process.pid) } }),
    port => spawn(process.execPath, [bin, '--config', 'vite.render.config.ts', '--port', String(port), '--strictPort'], { cwd: APP_DIR, windowsHide: true, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VIDBARS_RENDER_PID: String(process.pid) } }),
  ]
  for (const way of ways) {
    const port = await freePort()
    let gone = false
    const child = way(port)
    child.on('error', () => { gone = true })
    child.on('exit', () => { gone = true })
    const until = Date.now() + 90_000
    while (!gone && Date.now() < until) {
      if (await ping(`http://127.0.0.1:${port}/api/ping`)) {
        vite = child
        ORIGIN = `http://127.0.0.1:${port}`
        child.removeAllListeners('exit')
        child.on('exit', () => { if (vite === child) { vite = null; log('the page server stopped; starting it again'); void startServer().catch(err => log('page server:', err.message)) } })
        return
      }
      await sleep(400)
    }
    try { child.kill() } catch { /* never started */ }
  }
  throw new Error('the page server did not start')
}

function stopServer() {
  const v = vite
  vite = null
  if (!v) return
  v.removeAllListeners('exit')
  if (WIN) { try { execFileSync('taskkill', ['/pid', String(v.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* gone */ } }
  else { try { v.kill() } catch { /* gone */ } }
}

// ── Files ─────────────────────────────────────────────────────────────────────────────────────────────────
const isUnc = p => /^[\\/]{2}/.test(p)
/** The file behind a stored media url (main.cjs mediaPath: the same rules). */
function mediaPath(u) {
  if (typeof u !== 'string' || !u.startsWith('/') || u.startsWith('//')) return null
  let parsed
  try { parsed = new URL(u, 'http://x') } catch { return null }
  const route = parsed.pathname.toLowerCase()
  let p = null
  if (route === '/api/file' || route === '/api/thumb') {
    const q = parsed.searchParams.get('path')
    p = q && path.isAbsolute(q) && !isUnc(q) ? path.normalize(q) : null
  } else if (!(route === '/api' || route.startsWith('/api/') || route.startsWith('/api.'))) {
    let parts
    try { parts = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent) } catch { return null }
    const abs = parts.length ? path.resolve(PUBLIC_DIR, ...parts) : null
    p = abs && abs.startsWith(PUBLIC_DIR + path.sep) ? abs : null
  }
  if (!p) return null
  try { return fs.realpathSync.native(p) } catch { return null }
}

const RESERVED_STEM = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i
/** A new file <dir>\<name> <stamp>.<ext>, never one that is there (as VidBars names what it saves). */
function newFile(dir, name, ext) {
  let safe = Array.from(String(name || '').toWellFormed().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_'))
    .slice(0, 80).join('').replace(/^[.\s]+|[.\s]+$/g, '') || 'clip'
  if (safe.includes('.') && RESERVED_STEM.test(safe.split('.')[0].trimEnd())) safe = '_' + safe
  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  fs.mkdirSync(dir, { recursive: true })
  for (let n = 1; n <= 99; n++) {
    const f = path.join(dir, `${safe} ${stamp}${n > 1 ? ` (${n})` : ''}.${ext}`)
    if (!fs.existsSync(f)) return f
  }
  throw new Error('Too many files of this name saved this second')
}
/** Where VidBars saves what it makes: Pictures\VidBars Effects, Videos\VidBars Movies (its own folder when
 *  those are on a network share, which it cannot read back from). */
function saveDir(kind) {
  const base = kind === 'movie'
    ? [app.getPath('videos'), path.join(process.env.APPDATA || app.getPath('userData'), 'VidBars', 'Saved Movies')]
    : [app.getPath('pictures'), path.join(process.env.APPDATA || app.getPath('userData'), 'VidBars', 'Saved Images')]
  return path.join(base.find(b => !isUnc(b)) ?? base[1], kind === 'movie' ? 'VidBars Movies' : 'VidBars Effects')
}

const ffmpeg = args => new Promise((resolve, reject) =>
  execFile(sk.bin('ffmpeg'), args, { windowsHide: true, maxBuffer: 1 << 24 }, (err, out, errOut) =>
    err ? reject(new Error(`ffmpeg: ${String(errOut || err.message).trim().split('\n').pop()}`)) : resolve(out)))

/** A shot's full-size frames as a movie with the clip's sound over the same frames (sketchWorker bakeEncode:
 *  the same settings), or a looping GIF for a GIF. The frames stay until the file is made. */
async function encodeShot(dir, meta, clip, outFile, gif) {
  const count = meta.end - meta.first
  const args = ['-v', 'error', '-y', '-framerate', String(meta.fps), '-start_number', String(meta.first), '-i', path.join(dir, '%06d.jpg')]
  if (gif) args.push('-frames:v', String(count), '-vf', 'split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a', '-loop', '0', outFile)
  else {
    if (clip?.audio) args.push('-ss', (meta.first / meta.fps).toFixed(6), '-t', (count / meta.fps).toFixed(6), '-i', clip.file, '-map', '0:v', '-map', '1:a?', '-c:a', 'aac', '-b:a', '192k', '-shortest')
    args.push('-frames:v', String(count), '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-threads', '16', '-preset', 'medium', '-crf', '16',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outFile)
  }
  const tmp = outFile.replace(/(\.\w+)$/, '.part$1')
  args[args.length - 1] = tmp
  try {
    await ffmpeg(args)
    // Named as finished only once every frame reads back from it.
    if (!gif) {
      const n = await framesIn(tmp)
      if (n !== null && n !== count) throw new Error(`Its movie has ${n} frames, not ${count}`)
    }
    fs.renameSync(tmp, outFile)
  } finally { try { fs.unlinkSync(tmp) } catch { /* made, or never begun */ } }
  return outFile
}

/** How many pictures a movie file holds, read back from it; null when that can not be asked. */
const framesIn = file => new Promise(resolve =>
  execFile(sk.bin('ffprobe'), ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file],
    { windowsHide: true }, (err, out) => { const n = parseInt(String(out).trim(), 10); resolve(err || !Number.isFinite(n) ? null : n) }))

/** The newest change anywhere under a folder (a drawing being made writes there), 0 when it has none. */
function newestIn(dir) {
  let newest = 0, seen = 0
  const walk = (d, depth) => {
    let es
    try { es = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      if (++seen > 30000) return
      const p = path.join(d, e.name)
      try { const t = fs.statSync(p).mtimeMs; if (t > newest) newest = t } catch { /* went meanwhile */ }
      if (e.isDirectory() && depth < 5) walk(p, depth + 1)
    }
  }
  walk(dir, 0)
  return newest
}

// ── Hands: a page and drawing workers each ─────────────────────────────────────────────────────────────────
const hands = []
function makeHand(i) {
  const set = sk.makeSet(` ${i + 1}`)
  // A drawing ended here is an error for its shot, never a quiet change of how things are found.
  set.strict = true
  const hand = { i, set, win: null, pending: new Map(), beat: Date.now(), cur: null, poisoned: null, collateral: false, oom: false, fail: null }
  hands.push(hand)
  return hand
}
const handOf = e => hands.find(h => h.win && !h.win.isDestroyed() && h.win.webContents === e.sender && e.senderFrame === e.sender.mainFrame) ?? null

async function ensurePage(hand) {
  if (hand.win && !hand.win.isDestroyed()) return
  const win = new BrowserWindow({
    show: false, width: 640, height: 360,
    webPreferences: { preload: path.join(__dirname, 'lookRenderPreload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  hand.win = win
  win.webContents.on('render-process-gone', (_e, d) => { log(`hand ${hand.i + 1}: its page stopped (${d.reason})`); dropPage(hand, 'the drawing page stopped') })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  await win.loadURL(`${ORIGIN}/render.html`)
  const until = Date.now() + 120_000
  while (Date.now() < until) {
    if (await win.webContents.executeJavaScript('!!window.__lookRender').catch(() => false)) return
    await sleep(250)
  }
  dropPage(hand, 'the drawing page did not load')
  throw new Error('the drawing page did not load')
}
/** Let go of a hand's page (it is stuck or gone): whoever waits on it is told, and the next shot gets a new one. */
function dropPage(hand, why) {
  const win = hand.win
  hand.win = null
  try { hand.fail?.(new Error(why)) } catch { /* nobody waiting */ }
  try { if (win && !win.isDestroyed()) win.destroy() } catch { /* gone */ }
}

/** A drawing is stuck: end it. Its shot is told at once, and any other shot caught by the same stop is not
 *  blamed for it. */
function stuck(hand, why) {
  if (hand.poisoned) return
  log(`hand ${hand.i + 1}: STUCK on "${hand.cur?.shot.label}": ${why}`)
  hand.poisoned = why
  const { sam3 } = hand.set.kill(why)
  if (sam3) for (const h of hands) if (h !== hand && h.set.inSam3 > 0) h.collateral = true
  for (const p of hand.pending.values()) p.done?.()
}

function watch() {
  const now = Date.now()
  for (const hand of hands) {
    const cur = hand.cur
    if (!cur || hand.poisoned) continue
    const patience = 2 ** (cur.tries - 1)
    for (const p of hand.pending.values()) {
      if (!p.job.clip) {
        if (now - p.started > STILL_MS * patience) stuck(hand, `a picture's drawing (${p.job.op}) did not finish in ${mins(STILL_MS * patience)}`)
        continue
      }
      const hard = (BASE_MS + p.job.clip.count * PER_FRAME_MS * ((p.job.side || 1400) / 1400) ** 2) * patience
      if (now - p.started > hard) { stuck(hand, `drawing ${what(p.job)} did not finish in ${mins(hard)}`); continue }
      // Its folder is looked at now and then: nothing new there for a long time, and it is stuck.
      if (now - p.looked > LOOK_MS) {
        p.looked = now
        p.active = Math.max(p.active, newestIn(sk.jobCacheDir(p.job)))
      }
      if (now - Math.max(p.started, p.active) > QUIET_MS * patience) stuck(hand, `drawing ${what(p.job)} made no progress for ${mins(QUIET_MS * patience)}`)
    }
    if (!hand.poisoned && !hand.pending.size && now - hand.beat > PAGE_MS * patience) {
      log(`hand ${hand.i + 1}: STUCK on "${cur.shot.label}": its page did nothing for ${mins(PAGE_MS * patience)}`)
      hand.poisoned = `nothing happened for ${mins(PAGE_MS * patience)}`
      dropPage(hand, hand.poisoned)
    }
  }
}
const mins = ms => (ms >= 90_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`)
const what = job => `${job.op === 'look' ? job.look : job.op} for frames ${job.clip.start + 1} to ${job.clip.start + job.clip.count}`

const OOM = /out of memory|CUDA error|cudaMalloc|CUBLAS_STATUS_ALLOC/i

function registerBridge() {
  const clipRange = c => c && typeof c === 'object' && /^[0-9a-f]{16}$/.test(c.id) && Number.isInteger(c.start) && c.start >= 0 &&
    Number.isInteger(c.count) && c.count > 0 && c.count <= 600 ? { id: c.id, start: c.start, count: c.count } : undefined

  // The drawing tools, as VidBars' own window has them (main.cjs vb:sketch-run: the same checks), on this hand's
  // own workers and under the watchdog.
  ipcMain.handle('lr:sketch-run', async (e, job) => {
    const hand = handOf(e)
    if (!hand || !hand.cur) return { error: 'Not allowed', log: '' }
    hand.beat = Date.now()
    const frames = Array.isArray(job?.frames) ? job.frames.filter(f => typeof f === 'string' && f.startsWith('data:image/')) : []
    const clip = clipRange(job?.clip)
    if (!clip && (!frames.length || frames.length > 600)) return { error: 'no pictures', log: '' }
    const objects = {}
    for (const [k, v] of Object.entries(job.objects || {})) if (Array.isArray(v)) objects[String(k)] = v.map(String)
    const dials = {}
    for (const [k, v] of Object.entries(job.dials || {})) if (/^[a-z_.]+$/.test(k) && Number.isFinite(v)) dials[k] = v
    const side = Number.isFinite(job.side) ? Math.max(64, Math.min(8192, Math.round(job.side))) : undefined
    const engine = job.engine === 'dino' || job.engine === 'sam3' ? job.engine : undefined
    const look = typeof job.look === 'string' && /^[a-z_]+$/.test(job.look) ? job.look : undefined
    const nums = o => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([, v]) => Number.isFinite(v)).map(([k2, v]) => [String(k2), v]))
    const sj = job.scale && typeof job.scale === 'object' ? job.scale : null
    const scale = sj ? { ref: Number.isFinite(sj.ref) ? sj.ref : undefined, lo: Number.isFinite(sj.lo) ? sj.lo : undefined, view: nums(sj.view), fixed: nums(sj.fixed) } : undefined
    const clean = { op: job.op, look, frames: clip ? undefined : frames, clip, objects, dials, side, engine, whole: job.whole === true, scale, peekOnly: job.peekOnly === true }
    // Only reading what is kept: at once, nothing to watch.
    if (clean.peekOnly) return hand.set.run(clean)
    // This try of the shot is over (a drawing of it was stuck): nothing more of it is drawn now.
    if (hand.poisoned) return { error: hand.poisoned, log: '' }
    const cur = hand.cur
    const p = { job: clean, started: Date.now(), looked: 0, active: 0, done: null }
    const key = crypto.randomBytes(6).toString('hex')
    hand.pending.set(key, p)
    try {
      // (Told at once when the watchdog ends it, also where the worker's own answer is slow to come.)
      const res = await Promise.race([hand.set.run(clean), new Promise(resolve => { p.done = () => resolve({ error: hand.poisoned || 'stopped', log: '', stuck: true }) })])
      if (res && res.error && OOM.test(`${res.error}\n${res.log || ''}`)) hand.oom = true
      if (res && res.error && hand.cur === cur) log(`hand ${hand.i + 1}: ${clean.op}${look ? ` ${look}` : ''} for "${cur.shot.label}": ${res.error}`)
      return res
    } finally {
      hand.pending.delete(key)
      hand.beat = Date.now()
    }
  })
  ipcMain.handle('lr:sketch-clip', async (e, u) => {
    const hand = handOf(e)
    if (!hand || !hand.cur) return { error: 'Not allowed' }
    hand.beat = Date.now()
    const p = mediaPath(u)
    if (!p || !/\.(mp4|webm|mov|m4v|mkv|ogv|gif)$/i.test(p)) return { error: 'its file is not on this computer' }
    try {
      const info = await sk.clipInfo(p)
      hand.cur.clip = { id: info.id, file: p, audio: info.audio }
      return info
    } catch (err) { return { error: String(err.message || err) } }
  })
  ipcMain.handle('lr:sketch-clip-frames', async (e, c) => {
    const hand = handOf(e)
    const r = hand && hand.cur && clipRange(c)
    if (!r) return { error: 'Not allowed' }
    hand.beat = Date.now()
    try { return { paths: await sk.clipChunk(r.id, r.start, r.count) } } catch (err) { return { error: String(err.message || err) } }
    finally { hand.beat = Date.now() }
  })

  // The shot's own numbers; what of it is already on disk comes back, and is not drawn again.
  ipcMain.handle('lr:open', (e, id, meta) => {
    const hand = handOf(e)
    const cur = hand?.cur
    if (!cur || cur.id !== id || !meta || ![meta.first, meta.end, meta.n, meta.w, meta.h].every(Number.isInteger) || !(meta.fps > 0) || meta.end <= meta.first) return []
    hand.beat = Date.now()
    cur.meta = { first: meta.first, end: meta.end, fps: meta.fps, n: meta.n, w: meta.w, h: meta.h }
    fs.mkdirSync(cur.dir, { recursive: true })
    store.writeJson(path.join(cur.dir, 'meta.json'), cur.meta)
    const have = haveFrames(cur.dir, cur.meta)
    cur.have = new Set(have)
    cur.report()
    return have
  })
  ipcMain.handle('lr:frame', (e, id, frame, dataUrl) => {
    const hand = handOf(e)
    const cur = hand?.cur
    if (!cur || cur.id !== id || !cur.meta || !Number.isInteger(frame) || frame < cur.meta.first || frame >= cur.meta.end) return false
    const m = /^data:image\/jpeg;base64,(.*)$/s.exec(typeof dataUrl === 'string' ? dataUrl : '')
    if (!m) return false
    hand.beat = Date.now()
    store.writeFile(store.frameFile(cur.dir, frame), Buffer.from(m[1], 'base64'))
    cur.have.add(frame)
    cur.report()
    return !store.stopAsked(cur.job.id)
  })
  ipcMain.on('lr:note', (e, id, note) => {
    const hand = handOf(e)
    if (!hand?.cur || hand.cur.id !== id) return
    hand.beat = Date.now()
    hand.cur.note = String(note).slice(0, 200)
    hand.cur.report()
  })
  ipcMain.on('lr:ends', (e, id, end) => {
    const cur = handOf(e)?.cur
    if (!cur || cur.id !== id || !cur.meta || !Number.isInteger(end) || end <= cur.meta.first || end > cur.meta.end) return
    cur.meta.end = end
    store.writeJson(path.join(cur.dir, 'meta.json'), cur.meta)
  })
}

function haveFrames(dir, meta) {
  let names = []
  try { names = fs.readdirSync(dir) } catch { /* none yet */ }
  return names.filter(n => /^\d{6}\.jpg$/.test(n)).map(n => Number(n.slice(0, 6))).filter(f => f >= meta.first && f < meta.end)
}

// ── A job ──────────────────────────────────────────────────────────────────────────────────────────────────
/** The mixer's own sizes (utils/fx/clipMotion MOTION_SIDE, MIX_DRAW_SIDE) unless the job says otherwise. */
const DRAW = { side: 960, drawSide: 1280, quality: 0.88 }
/** A bake's (LookMixer BAKE_SIDE: the shot's own size; utils/fx/clipRun's JPEG). */
const BAKE = { side: 8192, quality: 0.95 }

async function runJob(job) {
  const bake = job.mode === 'bake'
  const st = store.readStatus(job.id) || { id: job.id, mode: job.mode, nodeId: job.nodeId, created: job.created, shots: {} }
  st.state = 'running'
  st.started ??= Date.now()
  st.pid = process.pid
  delete st.finished
  let wrote = 0, timer = null
  const save = (now = false) => {
    st.beat = Date.now()
    if (now || Date.now() - wrote > 700) { clearTimeout(timer); timer = null; wrote = Date.now(); store.writeStatus(job.id, st) }
    else timer ??= setTimeout(() => { timer = null; wrote = Date.now(); store.writeStatus(job.id, st) }, 700)
  }
  const shotSt = s => (st.shots[s.key] ??= { label: s.label, look: s.look, state: 'waiting', drawn: 0, of: 0, tries: 0 })
  const stopped = () => store.stopAsked(job.id)
  const dirOf = s => store.framesDir(s.engine, bake ? `${s.look}full` : s.look)

  // What is already whole on disk is done before anything is drawn.
  const queue = []
  for (const s of job.shots) {
    const v = shotSt(s)
    if (bake && v.out && fs.existsSync(v.out)) { v.state = 'done'; continue }
    const meta = store.readJson(path.join(dirOf(s), 'meta.json'))
    if (!s.still && meta && !bake) {
      const have = haveFrames(dirOf(s), meta).length
      v.drawn = have; v.of = meta.end - meta.first
      if (have >= v.of) { v.state = 'done'; delete v.error; delete v.note; continue }
    }
    v.state = 'waiting'; v.tries = 0; delete v.error
    v.note = 'Waiting its turn'
    queue.push({ shot: s, tries: 0 })
  }
  // Looks these shots no longer wear: their frames go (the one before the current is kept).
  for (const s of job.shots) store.sweepFrames(s.engine, path.basename(dirOf(s)))
  let allowed = Math.min(HANDS, Number.isInteger(job.hands) ? Math.max(1, job.hands) : HANDS)
  st.hands = allowed
  const say = () => {
    const vs = Object.values(st.shots)
    const done = vs.filter(v => v.state === 'done').length
    const stuckN = vs.filter(v => v.state === 'stuck').length, failed = vs.filter(v => v.state === 'failed').length
    st.note = `${done} of ${vs.length} shots ${bake ? 'made' : 'drawn'}`
      + (stuckN ? `, ${stuckN} set aside to try again` : '') + (failed ? `, ${failed} could not be ${bake ? 'made' : 'drawn'}` : '')
  }
  say()
  save(true)
  log(`job ${job.id} (${job.mode}): ${queue.length} of ${job.shots.length} shots to do, ${allowed} at a time`)

  const work = async hand => {
    while (queue.length && !stopped()) {
      if (hand.i >= allowed) break
      // The shot being looked at in the mixer goes first.
      const wanted = store.firstAsked(job.id)
      const at = wanted ? queue.findIndex(q => q.shot.key === wanted) : -1
      const item = at >= 0 ? queue.splice(at, 1)[0] : queue.shift()
      const s = item.shot, v = shotSt(s)
      item.tries++
      v.state = 'drawing'; v.tries = item.tries; delete v.error
      v.note = item.tries > 1 ? `Try ${item.tries}` : 'Starting'
      save(true)
      const t0 = Date.now()
      const res = await runShot(hand, job, s, item.tries, dirOf(s), bake, v, save)
      const took = `${Math.round((Date.now() - t0) / 1000)} s`
      if (res.ok) {
        v.state = 'done'; delete v.note; delete v.error
        if (res.out) { v.out = res.out; v.video = !!res.video }
        log(`hand ${hand.i + 1}: "${s.label}" done in ${took}${res.made != null ? ` (${res.made} frames drawn, ${v.of - res.made} were kept)` : ''}`)
      } else if (res.stopped) {
        v.state = 'waiting'; v.note = 'Stopped'
        queue.unshift({ ...item, tries: item.tries - 1 })
        break
      } else if (res.oom && allowed > 1) {
        // The GPU cannot hold two shots' drawings: one at a time from here on. Not this shot's fault.
        allowed = 1
        st.hands = 1
        log(`hand ${hand.i + 1}: the GPU ran out of memory on "${s.label}"; drawing one shot at a time from here on`)
        v.state = 'waiting'; v.note = 'Waiting its turn (the GPU ran out of memory with two shots at once)'
        queue.unshift({ ...item, tries: item.tries - 1 })
        for (const h of hands) if (h.i >= allowed && !h.cur) h.set.stop()
      } else if (res.collateral) {
        // Another shot's stuck drawing took this one's with it: back in line, not counted against it.
        v.state = 'waiting'; v.note = 'Waiting its turn'
        queue.unshift({ ...item, tries: item.tries - 1 })
      } else if (item.tries < MAX_TRIES) {
        // Set aside: the other shots go on, and it is tried again after them, with more patience.
        v.state = 'stuck'; v.error = res.error
        v.note = `Set aside after try ${item.tries} of ${MAX_TRIES}; it is tried again after the other shots`
        log(`hand ${hand.i + 1}: "${s.label}" set aside after ${took} (try ${item.tries}): ${res.error}`)
        queue.push(item)
      } else {
        v.state = 'failed'; v.error = res.error
        v.note = `Could not be ${bake ? 'made' : 'drawn'} in ${MAX_TRIES} tries`
        log(`hand ${hand.i + 1}: "${s.label}" FAILED after ${MAX_TRIES} tries: ${res.error}`)
      }
      say()
      save(true)
    }
    // (A hand with nothing left lets go of the GPU for the one still drawing.)
    if (hand.i >= allowed || !queue.length) hand.set.stop()
  }
  // A shot set aside while the other hand was already finished is still picked up: hands work until none has any.
  for (;;) {
    await Promise.all(hands.slice(0, allowed).map(work))
    if (!queue.length || stopped()) break
  }
  clearTimeout(timer)

  const vs = job.shots.map(s => shotSt(s))
  if (stopped()) {
    for (const v of vs) if (v.state !== 'done' && v.state !== 'failed') { v.state = 'waiting'; v.note = 'Stopped' }
    st.state = 'stopped'
    say()
    st.note += ' (stopped)'
  } else {
    const failed = vs.filter(v => v.state === 'failed').length
    say()
    if (bake && job.film && !failed) {
      st.film = { state: 'making' }
      st.note = 'Joining the shots into one film'
      save(true)
      try {
        st.film = { state: 'done', path: await joinFilm(job, s => shotSt(s)) }
        say()
      } catch (err) {
        st.film = { state: 'failed', error: String(err.message || err) }
        st.note += `; the film could not be joined: ${st.film.error}`
        log('film:', st.film.error)
      }
    } else if (bake && job.film) {
      st.film = { state: 'failed', error: 'not every shot could be made' }
      st.note += '; no film was joined, as it would have a hole in it'
    }
    st.state = failed || st.film?.state === 'failed' ? 'failed' : 'done'
  }
  st.finished = Date.now()
  store.writeStatus(job.id, st)
  log(`job ${job.id}: ${st.state}. ${st.note}`)
}

/** One try of one shot on one hand. */
async function runShot(hand, job, s, tries, dir, bake, v, save) {
  const id = crypto.randomBytes(8).toString('hex')
  const cur = { id, job, shot: s, tries, dir, meta: null, have: new Set(), note: '', clip: null }
  cur.report = () => {
    if (cur.meta) { v.of = cur.meta.end - cur.meta.first; v.drawn = [...cur.have].filter(f => f >= cur.meta.first && f < cur.meta.end).length }
    if (cur.note) v.note = (tries > 1 ? `Try ${tries}: ` : '') + cur.note
    save()
  }
  hand.poisoned = null
  hand.collateral = false
  hand.oom = false
  try {
    await ensurePage(hand)
  } catch (err) {
    return { error: String(err.message || err) }
  }
  hand.cur = cur
  hand.beat = Date.now()
  const size = bake ? { side: Number(job.side) || BAKE.side, quality: Number(job.quality) || BAKE.quality }
    : { side: Number(job.side) || DRAW.side, drawSide: Number(job.drawSide) || DRAW.drawSide, quality: Number(job.quality) || DRAW.quality }
  const spec = { id, items: s.items, ...size }
  const gone = new Promise((_, reject) => { hand.fail = reject })
  gone.catch(() => {})
  let res
  try {
    res = await Promise.race([hand.win.webContents.executeJavaScript(`window.__lookRender.${s.still ? 'still' : 'shot'}(${JSON.stringify(spec)})`), gone])
  } catch (err) {
    res = { error: String(err.message || err) }
  }
  hand.fail = null
  hand.cur = null
  hand.pending.clear()
  try {
    if (res && res.stopped) return { stopped: true }
    if (hand.poisoned) {
      // The page that held a stuck drawing is not trusted with the next shot.
      dropPage(hand, hand.poisoned)
      return { error: hand.poisoned }
    }
    if (!res || res.error) {
      if (hand.collateral) return { collateral: true }
      return { error: (res && res.error) || 'nothing came back', oom: hand.oom || OOM.test(String(res && res.error)) }
    }
    if (s.still) {
      const m = /^data:image\/jpeg;base64,(.*)$/s.exec(res.url || '')
      if (!m) return { error: 'the picture came back empty' }
      const out = newFile(saveDir('effect'), s.name || s.label, 'jpg')
      store.writeFile(out, Buffer.from(m[1], 'base64'))
      return { ok: true, out, video: false }
    }
    // Whole on disk, or it is not done.
    if (!cur.meta) return { error: 'the shot was never opened' }
    const have = haveFrames(dir, cur.meta).length, of = cur.meta.end - cur.meta.first
    v.drawn = have; v.of = of
    if (have < of) return { error: `${of - have} of its ${of} frames are missing` }
    if (!bake) return { ok: true, made: res.made }
    v.note = 'Making its movie'
    save(true)
    const gif = !!s.items[0]?.gif
    const out = await encodeShot(dir, cur.meta, cur.clip, newFile(saveDir('effect'), s.name || s.label, gif ? 'gif' : 'mp4'), gif)
    // Its full-size frames have done their work.
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* swept later */ }
    return { ok: true, made: res.made, out, video: !gif }
  } catch (err) {
    return { error: String(err.message || err) }
  }
}

/** The finished shots end to end as one film, each with its own sound (cutMovie.cjs, as a deck's movie is). */
async function joinFilm(job, shotSt) {
  const cut = require('./cutMovie.cjs')
  const parts = job.shots.map(s => {
    const v = shotSt(s)
    const still = !v.video
    return { file: v.out, still, in: 0, len: still ? Math.max(0.2, Math.min(60, Number(s.hold) || 2)) : 0, fill: false, zoom: 1, x: 0, y: 0 }
  })
  const opened = await cut.open(parts)
  try {
    for (let i = 0; i < parts.length; i++) await cut.part(opened.id, i)
  } catch (err) { cut.drop(opened.id); throw err }
  return cut.close(opened.id, newFile(saveDir('movie'), job.filmName || 'Film look film', 'mp4'))
}

// ── The program ────────────────────────────────────────────────────────────────────────────────────────────
let beatTimer = null, watchTimer = null
function quit(code = 0) {
  clearInterval(beatTimer)
  clearInterval(watchTimer)
  for (const h of hands) { try { h.set.stop() } catch { /* gone */ } }
  try { sk.stop() } catch { /* gone */ }
  stopServer()
  try { if (store.readJson(store.RENDERER)?.pid === process.pid) fs.unlinkSync(store.RENDERER) } catch { /* gone */ }
  app.exit(code)
}

process.on('uncaughtException', err => log('error:', err && err.stack || err))
process.on('unhandledRejection', err => log('error:', err && err.stack || err))
app.on('window-all-closed', () => { /* pages come and go; the program ends when its jobs do */ })

app.whenReady().then(async () => {
  const other = store.renderer()
  if (other && other.pid !== process.pid) { console.log('A renderer is already running.'); app.exit(0); return }
  const beat = () => { try { store.writeJson(store.RENDERER, { pid: process.pid, beat: Date.now(), started }) } catch { /* next beat */ } }
  const started = Date.now()
  beat()
  beatTimer = setInterval(beat, 5000)
  log(`renderer started (pid ${process.pid}), store ${store.STORE}`)
  try {
    if (!store.openJobs().length) { log('nothing to draw'); quit(0); return }
    await startServer()
    registerBridge()
    for (let i = 0; i < HANDS; i++) makeHand(i)
    watchTimer = setInterval(watch, Math.min(15_000, Math.max(500, Math.min(QUIET_MS, PAGE_MS, STILL_MS) / 4)))
    store.prune()
    for (;;) {
      const open = store.openJobs()
      if (!open.length) {
        // A job written a moment after the last one ended is still taken.
        await sleep(3000)
        if (!store.openJobs().length) break
        continue
      }
      const job = open[0].job
      try { await runJob(job) } catch (err) {
        log(`job ${job.id}:`, err && err.stack || err)
        const st = store.readStatus(job.id) || { id: job.id, mode: job.mode, nodeId: job.nodeId, shots: {} }
        store.writeStatus(job.id, { ...st, state: 'failed', note: `The renderer failed: ${String(err && err.message || err)}`, finished: Date.now() })
      }
    }
    log('all jobs done')
    quit(0)
  } catch (err) {
    log('renderer:', err && err.stack || err)
    quit(1)
  }
})
