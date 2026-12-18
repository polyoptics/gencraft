// sketchWorker.cjs — runs sketchLook's depth, matte and line tools for VidBars.
//
// The tools live in the fcx24Poktnife checkout and run on its .audio-venv
// (torch + CUDA). They are never edited or copied: sketch_server.py
// executes them as they are, inside a cache folder per picture, so nothing
// is written into that checkout. It is ONE long-running process: models
// load on first use and stay loaded, and a picture's depth map, mattes and
// line layers are kept on disk by the picture's bytes, so asking again
// costs nothing.
//
// One job at a time: they share the one GPU.
//
//   node electron/sketchWorker.cjs depth pic.png [more frames...]
//   node electron/sketchWorker.cjs segment pic.png "hat=hat,cap" "dog=dog"
//   (SKETCH_ENGINE=dino uses Grounding DINO + SAM2 instead of SAM 3)
//   node electron/sketchWorker.cjs lines pic.png [person=person] [contour_w=5]

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const readline = require('readline')
const { spawn, execFile } = require('child_process')

const POKT = process.env.VIDBARS_SKETCHLOOK || 'D:\\Data\\AI\\ClaudeCode\\fcx24Poktnife'
const WIN = process.platform === 'win32'
const venvPython = venv => (WIN ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python'))
const PYTHON = venvPython(path.join(POKT, '.audio-venv'))
const SKETCH = path.join(POKT, 'sketchLook')
// (VIDBARS_SKETCH_SERVER: a stand-in for the drawing tools, for testing the renderer where they are not installed.)
const SERVER = process.env.VIDBARS_SKETCH_SERVER || path.join(__dirname, 'sketch_server.py')
// SAM 3 lives in its own venv (it needs a newer torch / transformers than
// the film's tools): a second worker, used for finding things when present.
const SAM3_PYTHON = process.env.VIDBARS_SAM3_PYTHON || venvPython(path.join(path.dirname(POKT), '.sam3-venv'))
const SAM3_SERVER = path.join(__dirname, 'sam3_server.py')
// Where the working files go (frames, mattes, drawn layers: tens of GB a film). The system's temp folder unless this
// machine names another: one line in %APPDATA%\VidBars\sketch-home.txt, a folder on a drive with room. A folder that
// cannot be made (the drive is not there) falls back to temp, so nothing is ever written to a wrong place.
function sketchHome() {
  if (process.env.VIDBARS_SKETCH_HOME) return process.env.VIDBARS_SKETCH_HOME
  try {
    const said = fs.readFileSync(path.join(process.env.APPDATA || os.homedir(), 'VidBars', 'sketch-home.txt'), 'utf8').trim()
    if (said && path.isAbsolute(said)) { fs.mkdirSync(said, { recursive: true }); return said }
  } catch { /* none named, or it cannot be reached */ }
  return path.join(os.tmpdir(), 'vidbars-sketch')
}
const HOME = sketchHome()
const OPS = new Set(['depth', 'segment', 'lines', 'formhatch', 'bghatch', 'look'])
// The looks that draw on the subject (and so need what Segment finds); the
// background ones use it only when a Segment card names something.
const SUBJECT_LOOKS = new Set(['hatch', 'cel', 'boil', 'misreg', 'construction', 'relight', 'formlight'])

/** Whether this machine can run the tools at all. */
function available() {
  return fs.existsSync(PYTHON) && ['tools/depth.py', 'tools/matte_auto.py', 'tools_scale/look_hybrid_colerase.py']
    .every(f => fs.existsSync(path.join(SKETCH, f)))
}

/** Whether SAM 3's venv is installed. */
const sam3Available = () => fs.existsSync(SAM3_PYTHON)

const toDataUrl = f => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64')

/** A long-running Python worker (one JSON request per line, one reply per
 *  line), started on first use and again after it stops. */
function worker(label, python, args, env = {}) {
  let proc = null, ready = null, nextId = 1, tail = '', failStart = null
  const waiting = new Map()
  const start = () => {
    if (ready) return ready
    ready = new Promise((resolve, reject) => {
      failStart = reject
      proc = spawn(python, ['-u', ...args], {
        cwd: HOME, windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', HF_HUB_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_SYMLINKS_WARNING: '1', ...env },
      })
      tail = ''
      proc.stderr.on('data', d => { tail = (tail + d).slice(-4000) })
      readline.createInterface({ input: proc.stdout }).on('line', line => {
        let msg
        try { msg = JSON.parse(line) } catch { return }
        if (msg.ready) { resolve(); return }
        const w = waiting.get(msg.id)
        if (w) { waiting.delete(msg.id); w(msg) }
      })
      const down = why => {
        proc = null
        ready = null
        reject(new Error(why))
        for (const w of waiting.values()) w({ error: why, log: tail })
        waiting.clear()
      }
      proc.on('error', err => down(String(err.message || err)))
      proc.on('exit', code => down(`the ${label} stopped (exit ${code})`))
    })
    return ready
  }
  return {
    async request(msg) {
      await start()
      const id = nextId++
      return new Promise(resolve => {
        waiting.set(id, resolve)
        proc.stdin.write(JSON.stringify({ id, ...msg }) + '\n')
      })
    },
    tail: () => tail,
    stop() { if (proc) { proc.removeAllListeners('exit'); proc.kill(); proc = null; ready = null } },
    /** End it NOW, whatever it is doing (a drawing that is stuck), with everything it started: whoever waits on it
     *  is told `why`, and the next ask starts a fresh one. */
    kill(why) {
      const p = proc
      if (!p) return
      p.removeAllListeners('exit')
      p.removeAllListeners('error')
      proc = null
      ready = null
      try { failStart?.(new Error(why)) } catch { /* already started */ }
      for (const w of waiting.values()) w({ error: why, log: tail, stuck: true })
      waiting.clear()
      if (WIN) { try { execFile('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {}) } catch { /* gone */ } }
      try { p.kill('SIGKILL') } catch { /* gone */ }
    },
    busy: () => waiting.size > 0,
  }
}

const sam3 = worker('SAM 3 worker', SAM3_PYTHON, [SAM3_SERVER, path.join(HOME, 'cache'), SKETCH])
/** A set of drawing workers with lines of their own. Three of the same worker, so that nothing quick waits behind
 *  something slow:
 *    sketch  draws clips (a chunk of a shot is minutes of drawing),
 *    live    draws single pictures (a still, a frame picked to look at: seconds),
 *    reader  only READS what is already drawn (VIDBARS_PEEK): every ask goes to
 *            it first, and comes back at once when the drawing is kept.
 *  Before, all three were one line: a dial moved on a drawn shot waited for
 *  whatever shot was being drawn ahead to finish its step.
 *  The app has one set. The standalone renderer (lookRender.cjs) makes one per shot it draws at a time, so two
 *  shots are drawn side by side and one that is stuck is ended without touching the other. SAM 3 is one worker
 *  for all of them. */
function makeSet(tag = '') {
  const cacheDir = path.join(HOME, 'cache')
  const set = {
    sketch: worker(`sketch worker${tag}`, PYTHON, [SERVER, SKETCH, cacheDir]),
    live: worker(`sketch worker (pictures)${tag}`, PYTHON, [SERVER, SKETCH, cacheDir]),
    reader: worker(`sketch reader${tag}`, PYTHON, [SERVER, SKETCH, cacheDir], { VIDBARS_PEEK: '1' }),
    queue: Promise.resolve(),
    liveQueue: Promise.resolve(),
    /** A drawing ended on purpose is an error, never a quiet fall back to another way of finding things. */
    strict: false,
  }
  set.run = job => run(job, set)
  set.stop = () => { set.sketch.stop(); set.live.stop(); set.reader.stop() }
  /** End whatever this set is drawing (and SAM 3, which it may be waiting on). */
  set.kill = why => {
    set.sketch.kill(why)
    set.live.kill(why)
    // SAM 3 only when this set is the one in it: another set's shot may be waiting its turn there, and is told.
    const sam = set.inSam3 > 0
    if (sam) sam3.kill(why)
    return { sam3: sam }
  }
  set.inSam3 = 0
  return set
}
const app = makeSet()

/** The folder a job's drawings are kept in as they are made (a stuck drawing stops writing there). */
function jobCacheDir(job) {
  if (!job || !job.clip) return null
  return path.join(HOME, 'cache', crypto.createHash('sha1').update(`clip|${job.clip.id}|${job.clip.start}|${job.clip.count}`).digest('hex').slice(0, 20))
}

// ------------------------------------------------------------------ clips
// A video card's frames, for a Run over the whole clip: read out of the
// file a chunk at a time (CHUNK frames, never the whole clip at once) into
// HOME/clips/<clip>/<first frame>/, each chunk then drawn as one sequence so
// boil, optical flow, temporal steadying and SAM 3's tracking see motion.
// The page names a clip only by the id clipInfo handed it: never a file.
const CLIPS = path.join(HOME, 'clips')
const CHUNK = 120
const FFMPEG_DIR = 'C:\\Users\\User\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-9.0.2-full_build\\bin'
/** ffmpeg / ffprobe: FFMPEG's folder, else on PATH, else the winget copy the film's scripts use. */
function bin(name) {
  const exe = WIN ? name + '.exe' : name
  if (process.env.FFMPEG) return path.join(path.dirname(process.env.FFMPEG), exe)
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    const f = path.join(d, exe)
    if (d && fs.existsSync(f)) return f
  }
  return path.join(FFMPEG_DIR, name + '.exe')
}
const exec = (name, args) => new Promise((resolve, reject) =>
  execFile(bin(name), args, { windowsHide: true, maxBuffer: 1 << 24 }, (err, out, errOut) =>
    err ? reject(new Error(`${name}: ${String(errOut || err.message).trim().split('\n').pop()}`)) : resolve(out)))
/** clip id → { file, fps, n, w, h, audio } */
const clips = new Map()

/** A video file's clip: its id, frame rate, frame count and size. */
async function clipInfo(file) {
  const st = fs.statSync(file)
  const id = crypto.createHash('sha1').update(`${path.resolve(file)}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16)
  const known = clips.get(id)
  if (known) return { id, fps: known.fps, n: known.n, w: known.w, h: known.h, audio: known.audio }
  const j = JSON.parse(await exec('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,width,height,r_frame_rate,avg_frame_rate,nb_frames:format=duration', '-of', 'json', file]))
  const v = (j.streams || []).find(s => s.codec_type === 'video')
  if (!v) throw new Error('no video in the file')
  const rate = r => { const [a, b] = String(r || '0/1').split('/').map(Number); return b ? a / b : 0 }
  const fps = rate(v.avg_frame_rate) || rate(v.r_frame_rate) || 24
  const n = Number(v.nb_frames) || Math.round(Number(j.format?.duration || 0) * fps)
  if (!n) throw new Error('could not count the frames')
  const info = { file, fps, n, w: v.width, h: v.height, audio: (j.streams || []).some(s => s.codec_type === 'audio') }
  clips.set(id, info)
  return { id, fps, n, w: info.w, h: info.h, audio: info.audio }
}

/** Frames start .. start+count of a clip as PNGs (long edge at most 4096):
 *  their paths. Read once; a clip's chunks stay a few days. */
async function clipChunk(id, start, count) {
  const c = clips.get(id)
  if (!c) throw new Error('unknown clip')
  const dir = path.join(CLIPS, id, String(start).padStart(6, '0') + '_' + count)
  if (!fs.existsSync(path.join(dir, 'done'))) {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    await exec('ffmpeg', ['-v', 'error', '-ss', (start / c.fps).toFixed(6), '-i', c.file, '-frames:v', String(count),
      '-vf', "scale='if(gte(iw,ih),min(4096,iw),-2)':'if(gte(iw,ih),-2,min(4096,ih))'", '-start_number', '0', path.join(dir, '%04d.png')])
    fs.writeFileSync(path.join(dir, 'done'), '')
  }
  const now = new Date()
  fs.utimesSync(path.join(CLIPS, id), now, now)
  return fs.readdirSync(dir).filter(f => f.endsWith('.png')).sort().map(f => path.join(dir, f))
}

/** A clip bake's frames as they are drawn: HOME/bakes/<bake>/NNNNNN.jpg. */
function bakeFrame(bake, i, dataUrl) {
  const m = /^data:image\/jpeg;base64,(.*)$/s.exec(dataUrl)
  if (!m) throw new Error('not a JPEG')
  const dir = path.join(HOME, 'bakes', bake)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, String(i).padStart(6, '0') + '.jpg'), Buffer.from(m[1], 'base64'))
}

/** A bake's frames as an MP4 at the clip's rate, with the clip's sound over
 *  the same frames; the frames then go. Resolves the file written. */
async function bakeEncode(bake, id, start, count, outFile, gif = false) {
  const c = clips.get(id)
  if (!c) throw new Error('unknown clip')
  const dir = path.join(HOME, 'bakes', bake)
  const args = ['-v', 'error', '-y', '-framerate', String(c.fps), '-start_number', String(start), '-i', path.join(dir, '%06d.jpg')]
  if (gif) {
    // A looping GIF at the clip's rate, on a palette made from its own frames.
    args.push('-frames:v', String(count), '-vf', 'split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a', '-loop', '0', outFile)
    fs.mkdirSync(path.dirname(outFile), { recursive: true })
    try { await exec('ffmpeg', args) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    return outFile
  }
  if (c.audio) args.push('-ss', (start / c.fps).toFixed(6), '-t', (count / c.fps).toFixed(6), '-i', c.file, '-map', '0:v', '-map', '1:a?', '-c:a', 'aac', '-b:a', '192k', '-shortest')
  // -threads 16: left to pick for itself on this 32-thread PC, ffmpeg 9.0.2's
  // x264 crashed (no message) on about 2 runs in 5 of a 144-frame 1080p clip;
  // at 16 and under, 0 in 5 (measured 2026-12-14).
  args.push('-frames:v', String(count), '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-threads', '16', '-preset', 'medium', '-crf', '16',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outFile)
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  try { await exec('ffmpeg', args) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  return outFile
}

/** A bake that stopped: its frames go. */
function bakeDrop(bake) {
  fs.rmSync(path.join(HOME, 'bakes', bake), { recursive: true, force: true })
}

/** Clips not drawn for a few days go, and any bake left half-way. */
function pruneClips(days = 3) {
  for (const d of [CLIPS, path.join(HOME, 'bakes')]) {
    let es = []
    try { es = fs.readdirSync(d) } catch { continue }
    for (const e of es) {
      const p = path.join(d, e)
      try { if (Date.now() - fs.statSync(p).mtimeMs > days * 86400e3) fs.rmSync(p, { recursive: true, force: true }) } catch { /* in use */ }
    }
  }
}
pruneClips()

/** Frames as files under one folder named by their bytes: (hash, paths). */
function frameFiles(frames) {
  const bufs = frames.map(f => {
    const m = /^data:image\/[\w+]+;base64,(.*)$/s.exec(f)
    return m ? Buffer.from(m[1], 'base64') : fs.readFileSync(f)
  })
  const h = crypto.createHash('sha1')
  for (const b of bufs) h.update(crypto.createHash('sha1').update(b).digest())
  const hash = h.digest('hex').slice(0, 20)
  const dir = path.join(HOME, 'in', hash)
  fs.mkdirSync(dir, { recursive: true })
  const paths = bufs.map((b, i) => {
    const f = path.join(dir, `${String(i).padStart(4, '0')}.img`)
    if (!fs.existsSync(f)) fs.writeFileSync(f, b)
    return f
  })
  return { hash, paths }
}

/**
 * job: { op: 'depth' | 'segment' | 'lines' | 'formhatch' | 'bghatch',
 *        frames: (dataUrl | path)[],
 *        objects?: { [name]: string[] }  — what to find (segment, the looks),
 *        engine?: 'sam3' | 'dino'        — what finds it: SAM 3 (the default
 *                                          where .sam3-venv exists) or
 *                                          Grounding DINO + SAM2,
 *        side?: number                   — a look's long edge,
 *        dials?: { [dial]: number }      — a look's dials }
 * Resolves, with `log` (the tools' output), `seconds` and `engine` (what
 * found the things):
 *   depth   { frames: dataUrl[] }  nearer = brighter
 *   segment { objects: { name: dataUrl[] } }  white = the thing, one per
 *           instance, plus 'figure' (all of them); {} when nothing was found
 *   lines / formhatch / bghatch  { frames: [{ layer: dataUrl }], colors }
 *   or { error }.
 */
async function run(job, set = app) {
  // What is kept comes back at once, whatever is being drawn.
  const hit = await runNow(job, set.reader, set).catch(() => null)
  if (hit && !hit.error) return hit
  if (job.peekOnly) return { miss: true }
  if (job.clip) {
    const p = set.queue.then(() => runNow(job, set.sketch, set))
    set.queue = p.catch(() => {})
    return p
  }
  const p = set.liveQueue.then(() => runNow(job, set.live, set))
  set.liveQueue = p.catch(() => {})
  return p
}

async function runNow({ op, look, frames, clip, objects, side, dials, engine, whole, scale }, sketch, set) {
  const peek = sketch === set.reader
  if (!available()) return { error: `sketchLook tools not found at ${POKT}`, log: '' }
  if (!OPS.has(op)) return { error: `unknown op ${op}`, log: '' }
  if (!frames?.length && !clip) return { error: 'no frames', log: '' }
  try {
    fs.mkdirSync(HOME, { recursive: true })
    // A clip's chunk (by its clip id and range: one sequence, its results
    // handed back as files: a chunk's worth of data urls would be far too
    // much to pass about), or the page's own pictures.
    // (Reading only: a chunk whose frames are not out of the file yet has nothing kept.)
    if (peek && clip && !fs.existsSync(path.join(CLIPS, clip.id, String(clip.start).padStart(6, '0') + '_' + clip.count, 'done'))) return { error: 'not kept' }
    const { hash, paths } = clip
      ? { hash: crypto.createHash('sha1').update(`clip|${clip.id}|${clip.start}|${clip.count}`).digest('hex').slice(0, 20),
          paths: await clipChunk(clip.id, clip.start, clip.count) }
      : frameFiles(frames)
    const toUrl = clip ? f => f : toDataUrl
    // What finds the things: SAM 3 unless asked otherwise or not installed.
    // `whole`: nothing named, the whole picture is the subject: nothing to find.
    const finds = !whole && (op === 'segment' || op === 'lines' || op === 'formhatch' || (op === 'look' && SUBJECT_LOOKS.has(look)) ||
      ((op === 'bghatch' || op === 'look') && objects))
    let used = finds ? (engine !== 'dino' && sam3Available() ? 'sam3' : 'dino') : undefined
    let note = ''
    if (used === 'sam3' && peek) {
      // SAM 3's own worker is not asked when only reading: its masks are read where the drawing kept them.
      // (Who is who among the characters, and what is in front, is read from its own files: nothing else keeps it.)
      if (op === 'segment' && !(objects?._cast || objects?._fore)) return { error: 'not kept' }
    } else if (used === 'sam3') {
      set.inSam3++
      const r = await sam3.request({ op: 'segment', src: hash, frames: paths, objects }).finally(() => { set.inSam3-- })
      if (r.error && (r.stuck || set.strict)) return { error: `SAM 3: ${r.error}`, log: r.log || '', stuck: !!r.stuck }
      if (r.error) { used = 'dino'; note = `SAM 3 failed (${r.error}); used Grounding DINO + SAM2\n${r.log || ''}` }
      else if (op === 'segment') {
        // What SAM 3 found, and how big each thing is on screen (the card shows it).
        const sc = objects?._cast || objects?._fore ? {} : await sketch.request({ op: 'scales', src: hash, frames: paths, objects, engine: used, scale })
        return {
          objects: Object.fromEntries(Object.entries(r.objects).map(([n, fs_]) => [n, fs_.map(toUrl)])),
          scales: sc.scales ?? {}, log: r.log || '', seconds: r.seconds, engine: used,
        }
      }
    }
    const job = { op, look, src: hash, frames: paths, objects, side, dials, engine: used, whole: !!whole, scale }
    let reply = await sketch.request(job)
    // Out of GPU memory (another program, or SAM 3's worker, holding it): free what this worker caches and try
    // once more, rather than hand back a drawing that is not there.
    if (!peek && reply.error && /out of memory|CUDA error|cudaMalloc|CUBLAS_STATUS_ALLOC/i.test(`${reply.error}
${reply.log || ''}`)) {
      note += `ran out of GPU memory (${reply.error}); tried again
`
      await sketch.request({ op: 'free' })
      reply = await sketch.request(job)
    }
    if (reply.error) return { error: reply.error, log: note + (reply.log || ''), ...(reply.stuck ? { stuck: true } : {}) }
    const out = { log: note + (reply.log || ''), seconds: reply.seconds, engine: used }
    if (op === 'depth') out.frames = reply.frames.map(toUrl)
    if (op === 'segment') {
      out.objects = Object.fromEntries(Object.entries(reply.objects).map(([n, fs_]) => [n, fs_.map(toUrl)]))
      if (!(objects?._cast || objects?._fore)) out.scales = (await sketch.request({ op: 'scales', src: hash, frames: paths, objects, engine: used, scale })).scales ?? {}
    }
    if (op === 'lines' || op === 'formhatch' || op === 'bghatch' || op === 'look') {
      out.frames = reply.frames.map(f => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, toUrl(v)])))
      out.colors = reply.colors
    }
    return out
  } catch (err) {
    return { error: String(err.message || err), log: sketch.tail() }
  }
}

function stop() {
  app.stop()
  sam3.stop()
}

module.exports = { run, available, sam3Available, stop, clipInfo, clipChunk, bakeFrame, bakeEncode, bakeDrop, CHUNK, bin, makeSet, jobCacheDir, HOME, clips }

if (require.main === module) {
  // node electron/sketchWorker.cjs look:cel pic.png ...  runs one of the drawing looks
  const [opArg, ...rest] = process.argv.slice(2)
  const [op, look] = opArg.split(':')
  const frames = rest.filter(a => !a.includes('='))
  const kv = rest.filter(a => a.includes('=')).map(a => a.split('='))
  const dials = Object.fromEntries(kv.filter(([, v]) => !isNaN(Number(v))).map(([k, v]) => [k, Number(v)]))
  const objects = Object.fromEntries(kv.filter(([, v]) => isNaN(Number(v))).map(([n, ps]) => [n, ps.split(',')]))
  const outDir = process.env.SKETCH_OUT || process.cwd()
  const save = (name, url) => { const f = path.join(outDir, name); fs.writeFileSync(f, Buffer.from(url.split(',')[1], 'base64')); console.log('wrote', f) }
  const once = async () => {
    const t0 = Date.now()
    const r = await run({ op, look, frames: frames.map(f => path.resolve(f)), objects, dials, side: 1400, engine: process.env.SKETCH_ENGINE })
    if (r.error) console.error('ERROR', r.error, r.log)
    console.log(`${op}: ${((Date.now() - t0) / 1000).toFixed(1)} s (worker ${r.seconds} s, ${r.engine ?? ''})`)
    return r
  }
  ;(async () => {
    const r = await once()
    r.frames?.forEach((u, i) => typeof u === 'string' ? save(`${op}_${i}.png`, u) : Object.entries(u).forEach(([k, v]) => save(`${op}_${i}_${k}.png`, v)))
    for (const [n, us] of Object.entries(r.objects || {})) us.forEach((u, i) => save(`mask_${n}_${i}.png`, u))
    if (r.colors) console.log(r.colors)
    await once()  // again: should come from the cache
    stop()
  })()
}
