// lookRenderStore.cjs — where the standalone look renderer keeps its work, and how it is started.
//
// The renderer (lookRender.cjs) is a program of its own: VidBars only writes a job here and starts it, then
// reads how it is going. Everything is plain files, so a job outlives VidBars, the renderer and a reboot:
//
//   <store>/jobs/<job id>/job.json      what to draw: the shots, each with the look it wears (written once)
//   <store>/jobs/<job id>/status.json   how it is going (rewritten by the renderer as it goes)
//   <store>/jobs/<job id>/stop          asked to stop
//   <store>/frames/<shot>/<look>/NNNNNN.jpg   a shot's finished frames through one look, by frame number
//   <store>/frames/<shot>/<look>/meta.json    the shot's first and last frame, rate and size
//   <store>/bakes/<job id>/<n>/NNNNNN.jpg     full-size frames of a bake, until its movie is made
//   <store>/renderer.json               the renderer that is running (its process, when it last said so)
//
// No Electron in here: main.cjs, lookRender.cjs and a plain `node` all use it.

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')

const STORE = process.env.VIDBARS_RENDER_HOME
  || (process.env.APPDATA ? path.join(process.env.APPDATA, 'VidBars', 'Look Render') : path.join(os.homedir(), '.vidbars', 'look-render'))
const JOBS = path.join(STORE, 'jobs')
const FRAMES = path.join(STORE, 'frames')
const BAKES = path.join(STORE, 'bakes')
const RENDERER = path.join(STORE, 'renderer.json')
/** A renderer that has not said it is alive for this long is taken to be gone. */
const ALIVE_MS = 45_000

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
/** Written whole or not at all: a reader never sees half a file, and a crash never leaves one. */
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true })
  const tmp = `${f}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(v))
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, f); return } catch (err) {
      // (Windows: a reader has the old one open for an instant.)
      if (n >= 20) { try { fs.unlinkSync(tmp) } catch { /* left */ } throw err }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15)
    }
  }
}
function writeFile(f, buf) {
  const tmp = `${f}.tmp`
  fs.writeFileSync(tmp, buf)
  fs.renameSync(tmp, f)
}

const safe = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 24)
const jobId = id => typeof id === 'string' && /^[0-9a-f]{16}$/.test(id)
const lookId = s => typeof s === 'string' && /^[0-9a-z]{4,40}$/.test(s)

/** The folder a shot's frames through one look are kept in. `engine`: the look mixer's name for the shot
 *  ('mix:<tool>:<shot>'); `look`: the look as that shot wears it, hashed (utils/fx/clipMotion hashOf). */
const framesDir = (engine, look) => path.join(FRAMES, safe(engine), look)
const frameFile = (dir, n) => path.join(dir, String(n).padStart(6, '0') + '.jpg')

/** The frames kept for a shot and look: their folder, numbers, and the shot's own numbers (meta). */
function frames(engine, look) {
  if (typeof engine !== 'string' || !lookId(look)) return { dir: '', frames: [], meta: null }
  const dir = framesDir(engine, look)
  let names = []
  try { names = fs.readdirSync(dir) } catch { /* none yet */ }
  return { dir, frames: names.filter(n => /^\d{6}\.jpg$/.test(n)).map(n => Number(n.slice(0, 6))), meta: readJson(path.join(dir, 'meta.json')) }
}

/** A frame VidBars' own window drew before the renderer took the shot over: kept as the renderer's, unless it has it. */
function keep(engine, look, frame, dataUrl) {
  if (typeof engine !== 'string' || !engine || engine.length > 400 || !lookId(look) || !Number.isInteger(frame) || frame < 0 || frame > 999999) return false
  const m = typeof dataUrl === 'string' && /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
  if (!m) return false
  const f = frameFile(framesDir(engine, look), frame)
  if (fs.existsSync(f)) return true
  fs.mkdirSync(path.dirname(f), { recursive: true })
  writeFile(f, Buffer.from(m[1], 'base64'))
  return true
}

/** Looks a shot no longer wears: all but the two written last go (a changed look draws into a new folder). */
function sweepFrames(engine, keep) {
  const base = path.join(FRAMES, safe(engine))
  let dirs = []
  try { dirs = fs.readdirSync(base).map(n => ({ n, t: fs.statSync(path.join(base, n)).mtimeMs })) } catch { return }
  dirs.sort((a, b) => b.t - a.t)
  for (const d of dirs.filter(d => d.n !== keep).slice(1)) {
    try { fs.rmSync(path.join(base, d.n), { recursive: true, force: true }) } catch { /* next time */ }
  }
}

const jobDir = id => path.join(JOBS, id)
const readJob = id => (jobId(id) ? readJson(path.join(jobDir(id), 'job.json')) : null)
const readStatus = id => (jobId(id) ? readJson(path.join(jobDir(id), 'status.json')) : null)
const writeStatus = (id, s) => writeJson(path.join(jobDir(id), 'status.json'), s)
const stopAsked = id => fs.existsSync(path.join(jobDir(id), 'stop'))

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (err) { return err.code === 'EPERM' }
}

/** The renderer that is running, or null. */
function renderer() {
  const r = readJson(RENDERER)
  return r && pidAlive(r.pid) && Date.now() - (r.beat || 0) < ALIVE_MS ? r : null
}

/** Every job, oldest first, with how it stands. */
function jobs() {
  let ids = []
  try { ids = fs.readdirSync(JOBS).filter(jobId) } catch { /* none yet */ }
  return ids.map(id => ({ job: readJob(id), status: readStatus(id) })).filter(x => x.job)
    .sort((a, b) => (a.job.created || 0) - (b.job.created || 0))
}

const OPEN = new Set(['waiting', 'running'])
/** Jobs still to be drawn (waiting, or under way when their renderer went), oldest first. */
const openJobs = () => jobs().filter(x => OPEN.has(x.status?.state ?? 'waiting') && !stopAsked(x.job.id))

/** Start the renderer if none is running: a program of its own, which goes on when whoever started it closes.
 *  `electron`: the Electron to run it with (VidBars' own, or node_modules'). */
function launch(electron) {
  if (renderer()) return { started: false }
  const exe = electron || electronPath()
  if (!exe) return { error: 'Electron is not installed here (npm install in the vidbars folder)' }
  fs.mkdirSync(STORE, { recursive: true })
  const log = fs.openSync(path.join(STORE, 'renderer.log'), 'a')
  const env = { ...process.env }
  // VidBars' own window sets these for itself; the renderer is another program.
  for (const k of ['ELECTRON_RUN_AS_NODE', 'VIDBARS_USER_DATA', 'VIDBARS_DEBUG_PORT', 'VIDBARS_SELFTEST', 'VIDBARS_URL', 'VIDBARS_PORT']) delete env[k]
  // (Linux as root, where it is tested: Chromium will not start with its sandbox.)
  const root = process.platform === 'linux' && process.getuid?.() === 0
  const child = spawn(exe, [path.join(__dirname, 'lookRender.cjs'), ...(root ? ['--no-sandbox'] : [])], {
    cwd: path.resolve(__dirname, '..'), detached: true, windowsHide: true, stdio: ['ignore', log, log], env,
  })
  child.on('error', () => {})
  child.unref()
  fs.closeSync(log)
  // It says it is alive itself within a second or two; until then this stands for it, so it is not started twice.
  if (child.pid) writeJson(RENDERER, { pid: child.pid, beat: Date.now(), starting: true })
  return { started: true, pid: child.pid }
}

function electronPath() {
  try { return require(path.resolve(__dirname, '..', 'node_modules', 'electron')) } catch { return null }
}

/** Take a job in and see that a renderer is running. A job for the same tool and kind already open is stopped:
 *  the new one is what is wanted now (frames already drawn with the same look are found again, not redrawn). */
function start(job, electron) {
  const id = crypto.randomBytes(8).toString('hex')
  for (const x of openJobs()) {
    if (x.job.nodeId === job.nodeId && x.job.mode === job.mode) stop(x.job.id)
  }
  const full = { ...job, id, created: Date.now() }
  writeJson(path.join(jobDir(id), 'job.json'), full)
  writeStatus(id, firstStatus(full))
  const l = launch(electron)
  return l.error ? { error: l.error, id } : { id }
}

function firstStatus(job) {
  return {
    id: job.id, mode: job.mode, nodeId: job.nodeId, state: 'waiting', created: job.created, note: 'Waiting for the renderer',
    shots: Object.fromEntries(job.shots.map(s => [s.key, { label: s.label, look: s.look, state: 'waiting', drawn: 0, of: 0, tries: 0 }])),
  }
}

/** Ask a job to stop. What it drew is kept. */
function stop(id) {
  if (!jobId(id) || !readJob(id)) return false
  fs.writeFileSync(path.join(jobDir(id), 'stop'), '')
  // Nobody is drawing it: it is stopped now. (A running renderer says so itself.)
  const st = readStatus(id)
  if (st && OPEN.has(st.state) && !renderer()) writeStatus(id, { ...st, state: 'stopped', note: 'Stopped', finished: Date.now() })
  return true
}

/** How a tool's jobs stand: the newest of each kind, and whether a renderer is running. */
function status(nodeId) {
  const out = { renderer: !!renderer(), draw: null, bake: null }
  for (const x of jobs()) {
    if (x.job.nodeId !== nodeId || !x.status) continue
    out[x.job.mode === 'bake' ? 'bake' : 'draw'] = x.status
  }
  // A job that reads as under way with no renderer: it was cut short (the computer went off). Said as it is.
  for (const k of ['draw', 'bake']) {
    const s = out[k]
    if (s && OPEN.has(s.state) && !out.renderer && !stopAsked(s.id)) out[k] = { ...s, interrupted: true }
  }
  return out
}

/** How far shots are drawn on disk, whoever drew them and whenever: per shot, its frames through this look. */
function drawn(list) {
  const out = {}
  for (const x of Array.isArray(list) ? list.slice(0, 2000) : []) {
    if (!x || typeof x.key !== 'string' || typeof x.engine !== 'string' || !lookId(x.look)) continue
    const f = frames(x.engine, x.look)
    if (!f.meta) continue
    out[x.key] = { drawn: f.frames.filter(n => n >= f.meta.first && n < f.meta.end).length, of: f.meta.end - f.meta.first }
  }
  return out
}

/** Draw this shot of a job next (the one being looked at). */
function first(id, key) {
  if (!jobId(id) || typeof key !== 'string' || !readJob(id)) return false
  writeJson(path.join(jobDir(id), 'first.json'), { key })
  return true
}
const firstAsked = id => readJson(path.join(jobDir(id), 'first.json'))?.key ?? null

/** A finished bake's results have been put on the canvas (so they are put there once). */
function collected(id) {
  const st = readStatus(id)
  if (!st || st.collected) return false
  writeStatus(id, { ...st, collected: true })
  return true
}

/** A job as VidBars' window may write it: nothing but what the renderer reads, or null. */
function cleanJob(j) {
  if (!j || typeof j !== 'object' || typeof j.nodeId !== 'string' || !j.nodeId || j.nodeId.length > 200) return null
  if (j.mode !== 'draw' && j.mode !== 'bake') return null
  if (!Array.isArray(j.shots) || !j.shots.length || j.shots.length > 2000) return null
  const shots = []
  const seen = new Set()
  for (const s of j.shots) {
    if (!s || typeof s.key !== 'string' || seen.has(s.key) || typeof s.engine !== 'string' || !lookId(s.look) || !Array.isArray(s.items) || !s.items.length) return null
    const src = s.items[0]
    if (!src || src.kind !== 'source') return null
    seen.add(s.key)
    shots.push({
      key: s.key, label: String(s.label ?? 'Shot').slice(0, 200), engine: s.engine, look: s.look, items: s.items,
      ...(typeof s.name === 'string' ? { name: s.name.slice(0, 200) } : {}), ...(s.still === true ? { still: true } : {}),
      ...(Number.isFinite(s.hold) ? { hold: s.hold } : {}),
    })
  }
  if (JSON.stringify(shots).length > 64 << 20) return null
  return { nodeId: j.nodeId, mode: j.mode, shots, ...(j.film === true ? { film: true } : {}), ...(typeof j.filmName === 'string' ? { filmName: j.filmName.slice(0, 120) } : {}) }
}

/** Old jobs go: finished ones after a week, keeping each tool's newest of each kind. */
function prune() {
  const all = jobs()
  const newest = new Map()
  for (const x of all) newest.set(`${x.job.nodeId}|${x.job.mode}`, x.job.id)
  for (const x of all) {
    const st = x.status?.state
    if (OPEN.has(st ?? 'waiting') && !stopAsked(x.job.id)) continue
    if (newest.get(`${x.job.nodeId}|${x.job.mode}`) === x.job.id) continue
    if (Date.now() - (x.status?.finished || x.job.created || 0) < 7 * 86400e3) continue
    try { fs.rmSync(jobDir(x.job.id), { recursive: true, force: true }) } catch { /* next time */ }
    try { fs.rmSync(path.join(BAKES, x.job.id), { recursive: true, force: true }) } catch { /* next time */ }
  }
}

module.exports = {
  STORE, JOBS, FRAMES, BAKES, RENDERER, readJson, writeJson, writeFile, framesDir, frameFile, frames, keep, sweepFrames, jobDir, readJob, readStatus,
  writeStatus, stopAsked, renderer, jobs, openJobs, launch, start, stop, status, prune, jobId, lookId, pidAlive, drawn, collected, cleanJob, first, firstAsked,
}

// node electron/lookRenderStore.cjs            how every job stands
// node electron/lookRenderStore.cjs resume     start the renderer on whatever is still to draw
if (require.main === module) {
  const cmd = process.argv[2]
  if (cmd === 'resume') {
    const open = openJobs()
    if (!open.length) console.log('Nothing is waiting to be drawn.')
    else {
      const l = launch()
      console.log(l.error ?? (l.started ? `Renderer started on ${open.length} job(s). It runs on its own; this window can be closed.` : 'The renderer is already running.'))
    }
  }
  for (const x of jobs()) {
    const s = x.status || {}
    const shots = Object.values(s.shots || {})
    console.log(`${x.job.id}  ${x.job.mode.padEnd(4)}  ${String(s.state).padEnd(8)} ${shots.filter(v => v.state === 'done').length}/${shots.length} shots  ${s.note || ''}`)
    for (const v of shots) console.log(`    ${String(v.label).padEnd(28)} ${String(v.state).padEnd(8)} ${v.drawn}/${v.of}${v.tries > 1 ? `  try ${v.tries}` : ''}${v.error ? `  ${v.error}` : ''}`)
  }
  console.log(renderer() ? 'Renderer: running' : 'Renderer: not running')
}
