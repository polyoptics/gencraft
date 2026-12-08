import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { Plugin } from 'vite'
import Busboy from 'busboy'
import crypto from 'crypto'
import { pipeline } from 'stream'
import { spawn, type ChildProcess } from 'child_process'
import { encodeUrlParam, isServableDiskPath, isUncPath } from './src/utils/diskUrl'
import { libraryApi } from './libraryApi'

/** Vite plugin: POST /api/upload — saves files to public/uploads/, returns URL */
function fileUploadApi(): Plugin {
  const uploadDir = path.resolve(__dirname, 'public/uploads')

  function ensureDir() {
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true })
  }

  function detectMediaType(mime: string): 'image' | 'video' | 'audio' {
    if (mime.startsWith('video/')) return 'video'
    if (mime.startsWith('audio/')) return 'audio'
    return 'image'
  }

  return {
    name: 'file-upload-api',
    configureServer(server) {
      server.middlewares.use('/api/upload', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: 'Method not allowed' }))
          return
        }

        ensureDir()
        const bb = Busboy({ headers: req.headers as Record<string, string> })
        let fileProcessed: Promise<{ url: string; type: string; originalName: string }> | null = null

        bb.on('file', (_fieldname: string, file: NodeJS.ReadableStream, info: { filename: string; mimeType: string }) => {
          const { filename, mimeType } = info
          const uuid = crypto.randomUUID().slice(0, 8)
          const safeName = (filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_')
          const diskName = `${uuid}-${safeName}`
          const diskPath = path.join(uploadDir, diskName)
          const ws = fs.createWriteStream(diskPath)
          file.pipe(ws)

          fileProcessed = new Promise((resolve, reject) => {
            ws.on('finish', () => resolve({
              url: `/uploads/${diskName}`,
              type: detectMediaType(mimeType),
              originalName: filename,
            }))
            ws.on('error', reject)
          })
        })

        bb.on('finish', async () => {
          res.setHeader('Content-Type', 'application/json')
          if (fileProcessed) {
            try {
              const result = await fileProcessed
              res.end(JSON.stringify(result))
            } catch {
              res.statusCode = 500
              res.end(JSON.stringify({ error: 'Write failed' }))
            }
          } else {
            res.statusCode = 400
            res.end(JSON.stringify({ error: 'No file received' }))
          }
        })

        bb.on('error', () => {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: 'Upload failed' }))
        })

        req.pipe(bb)
      })
    },
  }
}

/** Tiny Vite plugin: serves GET/POST /api/user-templates backed by a JSON file */
function userTemplatesApi(): Plugin {
  const filePath = path.resolve(__dirname, 'user-templates.json')

  function readFile(): unknown[] {
    try {
      if (fs.existsSync(filePath)) {
        return JSON.parse(fs.readFileSync(filePath, 'utf-8'))
      }
    } catch { /* ignore parse errors */ }
    return []
  }

  return {
    name: 'user-templates-api',
    configureServer(server) {
      server.middlewares.use('/api/user-templates', (req, res) => {
        res.setHeader('Content-Type', 'application/json')

        if (req.method === 'GET') {
          res.end(JSON.stringify(readFile()))
          return
        }

        if (req.method === 'POST') {
          let body = ''
          req.on('data', (chunk: Buffer) => { body += chunk.toString() })
          req.on('end', () => {
            try {
              const data = JSON.parse(body)
              fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8')
              res.end(JSON.stringify({ ok: true }))
            } catch (e) {
              res.statusCode = 400
              res.end(JSON.stringify({ error: 'Invalid JSON' }))
            }
          })
          return
        }

        res.statusCode = 405
        res.end(JSON.stringify({ error: 'Method not allowed' }))
      })
    },
  }
}

/** Vite plugin: GET/POST /api/snapshots — full scene snapshots stored as individual JSON files */
function snapshotsApi(): Plugin {
  const dir = path.resolve(__dirname, 'snapshots')

  function ensureDir() {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  }

  function listSnapshots(): { id: string; name: string; savedAt: number; file: string }[] {
    ensureDir()
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'))
    return files.map(f => {
      try {
        const raw = fs.readFileSync(path.join(dir, f), 'utf-8')
        const data = JSON.parse(raw)
        return { id: data.id ?? f, name: data.name ?? f.replace('.json', ''), savedAt: data.savedAt ?? 0, file: f }
      } catch { return null }
    }).filter(Boolean) as { id: string; name: string; savedAt: number; file: string }[]
  }

  return {
    name: 'snapshots-api',
    configureServer(server) {
      // List all snapshots (metadata only)
      server.middlewares.use('/api/snapshots/list', (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(listSnapshots()))
      })

      // Get a specific snapshot by filename
      server.middlewares.use('/api/snapshots/load/', (req, res) => {
        const file = req.url?.replace(/^\//, '') ?? ''
        const filePath = path.join(dir, file)
        if (!file || !fs.existsSync(filePath)) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Not found' }))
          return
        }
        res.setHeader('Content-Type', 'application/json')
        fs.createReadStream(filePath).pipe(res)
      })

      // Save a new snapshot
      server.middlewares.use('/api/snapshots/save', (req, res) => {
        if (req.method !== 'POST') { res.statusCode = 405; res.end('{}'); return }
        let body = ''
        req.on('data', (chunk: Buffer) => { body += chunk.toString() })
        req.on('end', () => {
          try {
            const data = JSON.parse(body)
            ensureDir()
            const safeName = (data.name || 'snapshot').replace(/[^a-zA-Z0-9_-]/g, '_')
            const fileName = `${safeName}.json`
            fs.writeFileSync(path.join(dir, fileName), JSON.stringify(data), 'utf-8')
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ ok: true, file: fileName }))
          } catch {
            res.statusCode = 400
            res.end(JSON.stringify({ error: 'Invalid JSON' }))
          }
        })
      })

      // How the saved projects are arranged in the Templates list: folders,
      // what lies in each, and the order (src/utils/projectTree). One small
      // file beside the light copies; the saved projects themselves never
      // move. Written whole to a temp file and then renamed.
      const treeFile = path.join(dir, '.library', 'tree.json')
      server.middlewares.use('/api/snapshots/tree', (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        if (req.method === 'GET') {
          try { res.end(fs.readFileSync(treeFile, 'utf-8')) } catch { res.end('{"v":1,"items":[]}') }
          return
        }
        if (req.method !== 'POST') { res.statusCode = 405; res.end('{}'); return }
        let body = ''
        req.on('data', (chunk: Buffer) => { body += chunk.toString() })
        req.on('end', () => {
          try {
            const data = JSON.parse(body)
            if (!data || !Array.isArray(data.items)) throw new Error('not a tree')
            fs.mkdirSync(path.dirname(treeFile), { recursive: true })
            fs.writeFileSync(`${treeFile}.tmp`, JSON.stringify({ v: 1, items: data.items }, null, 1), 'utf-8')
            fs.renameSync(`${treeFile}.tmp`, treeFile)
            res.end('{"ok":true}')
          } catch {
            res.statusCode = 400
            res.end(JSON.stringify({ error: 'Invalid tree' }))
          }
        })
      })

      // A project cabinet's own files, in a folder of their own so they stay
      // out of the Templates list (utils/cabinetProjects). Written whole to a
      // temp file and then renamed: a failed save leaves nothing half-written.
      const cabinetDir = path.join(dir, 'cabinet')
      const cabinetFile = (req: { url?: string }) => {
        const name = (req.url ?? '').replace(/^\//, '').split('?')[0]
        return /^[\w-]+\.json$/.test(name) ? name : null
      }
      server.middlewares.use('/api/snapshots/cabinet/save/', (req, res) => {
        const name = cabinetFile(req)
        if (req.method !== 'POST' || !name) { res.statusCode = 400; res.end('{}'); return }
        fs.mkdirSync(cabinetDir, { recursive: true })
        const tmp = path.join(cabinetDir, `${name}.tmp`)
        const out = fs.createWriteStream(tmp)
        req.pipe(out)
        const fail = () => { res.statusCode = 500; res.end('{}'); fs.rm(tmp, { force: true }, () => {}) }
        out.on('error', fail)
        req.on('error', fail)
        out.on('finish', () => {
          try {
            fs.renameSync(tmp, path.join(cabinetDir, name))
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ ok: true, file: name }))
          } catch { fail() }
        })
      })
      server.middlewares.use('/api/snapshots/cabinet/load/', (req, res) => {
        const name = cabinetFile(req)
        const filePath = name ? path.join(cabinetDir, name) : ''
        if (!name || !fs.existsSync(filePath)) { res.statusCode = 404; res.end('{}'); return }
        res.setHeader('Content-Type', 'application/json')
        fs.createReadStream(filePath).pipe(res)
      })
      // A copy of a project saved through Templates.
      server.middlewares.use('/api/snapshots/cabinet/adopt/', (req, res) => {
        const name = cabinetFile(req)
        const from = new URL(req.url ?? '', 'http://x').searchParams.get('from') ?? ''
        const source = path.join(dir, path.basename(from))
        if (req.method !== 'POST' || !name || !from.endsWith('.json') || !fs.existsSync(source)) { res.statusCode = 400; res.end('{}'); return }
        fs.mkdirSync(cabinetDir, { recursive: true })
        fs.copyFile(source, path.join(cabinetDir, name), err => {
          if (err) { res.statusCode = 500; res.end('{}'); return }
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ok: true, file: name }))
        })
      })
      server.middlewares.use('/api/snapshots/cabinet/delete/', (req, res) => {
        const name = cabinetFile(req)
        if (req.method !== 'DELETE' || !name) { res.statusCode = 400; res.end('{}'); return }
        fs.rm(path.join(cabinetDir, name), { force: true }, () => {
          res.setHeader('Content-Type', 'application/json')
          res.end('{"ok":true}')
        })
      })

      // Delete a snapshot
      server.middlewares.use('/api/snapshots/delete/', (req, res) => {
        if (req.method !== 'DELETE') { res.statusCode = 405; res.end('{}'); return }
        const file = req.url?.replace(/^\//, '') ?? ''
        const filePath = path.join(dir, file)
        if (file && fs.existsSync(filePath)) fs.unlinkSync(filePath)
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ok: true }))
      })
    },
  }
}

/** Vite plugin: GET /api/browse?dir=<abs-or-relative path>
 *
 *  Lists the media files in a directory on disk so the Media Pool can point
 *  at a real folder. Files are returned as URLs the browser can load:
 *  anything under public/ is already served, and anything OUTSIDE it is
 *  streamed back through /api/file so the pool is not limited to the
 *  project. Dev-server only, which is the trust boundary here — this is a
 *  local-first tool, not a hosted service. */
function browseApi(): Plugin {
  const publicDir = path.resolve(__dirname, 'public')
  const MEDIA = /\.(png|jpe?g|webp|gif|avif|bmp|svg|mp4|webm|mov|mp3|wav|ogg|glb|gltf|fbx)$/i
  const IMAGE = /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i

  function kindOf(name: string): string {
    if (/\.(mp4|webm|mov)$/i.test(name)) return 'video'
    if (/\.(mp3|wav|ogg)$/i.test(name)) return 'audio'
    if (/\.(glb|gltf|fbx)$/i.test(name)) return 'model'
    return 'image'
  }

  // ── Thumbnails ────────────────────────────────────────────────────────
  //
  // Painting an 8.5 MB PNG into a 72 px tile is the client's second-biggest
  // cost after model posters, and it is one the dev server can retire for
  // good: encode a small copy once, keep it on disk, serve it forever.
  //
  // ONE width, not a {128,256,512} ladder. 384 covers the largest tile
  // (156 px) at DPR 2 and at pinned scale for about 20 KB, while a ladder
  // would triple the cache and re-encode the whole folder every time
  // someone taps a size chip.
  const THUMB_W = 384
  const thumbDir = path.resolve(__dirname, 'node_modules/.cache/vidbars-thumbs')

  // sharp is OPTIONAL and loaded through a NON-LITERAL specifier on
  // purpose: a literal import('sharp') makes `tsc -b` red on any machine
  // that does not have the 19 MB native binary — which is precisely the
  // machine the fallback exists for. Absent sharp the pool still lists,
  // scrolls, drags and drops; it just shows originals and glyphs.
  let sharpMod: { (input: string | Buffer): any; concurrency(n: number): void } | null = null
  let sharpInit: Promise<void> | null = null
  function initSharp(): Promise<void> {
    if (!sharpInit) sharpInit = (async () => {
      try {
        const spec = 'sharp'
        const m = await import(/* @vite-ignore */ spec)
        const s = (m.default ?? m) as typeof sharpMod
        // libvips defaults to one worker thread per core. On a 32-core box
        // that starves Vite's own transform/HMR path, which the user reads
        // as a slow editor — a worse failure than a slow thumbnail.
        s?.concurrency(1)
        sharpMod = s
      } catch { sharpMod = null }
    })()
    return sharpInit
  }

  function thumbKey(abs: string, mtimeMs: number, size: number, w: number): string {
    return crypto.createHash('sha1')
      .update(`${abs}|${Math.round(mtimeMs)}|${size}|${w}`)
      .digest('hex')
  }

  // The cache directory is indexed once and kept in memory, so deciding
  // whether a listing of 2000 files already has thumbnails costs one
  // readdir per server lifetime rather than 2000 existsSync calls per
  // browse.
  let thumbIndex: Set<string> | null = null
  function index(): Set<string> {
    if (!thumbIndex) {
      try { fs.mkdirSync(thumbDir, { recursive: true }) } catch { /* ignore */ }
      try { thumbIndex = new Set(fs.readdirSync(thumbDir)) } catch { thumbIndex = new Set() }
    }
    return thumbIndex
  }

  /** Cached file for a key, or null. `.jpg` is a sharp encode, `.png` a
   *  model poster the browser rendered once and handed back verbatim. */
  function cachedThumb(key: string): string | null {
    const idx = index()
    for (const ext of ['.jpg', '.png']) {
      if (!idx.has(key + ext)) continue
      const p = path.join(thumbDir, key + ext)
      if (fs.existsSync(p)) return p
      idx.delete(key + ext)   // deleted underneath us
    }
    return null
  }

  /** tmp + rename so a half-written file is never served. Rename failure is
   *  routine on Windows (Defender, another handle) and must NOT be fatal —
   *  the caller still has the bytes and still answers the request. */
  function writeThumb(key: string, ext: string, buf: Buffer): void {
    const tmp = path.join(thumbDir, `${key}.${process.pid}.tmp`)
    try {
      fs.mkdirSync(thumbDir, { recursive: true })
      fs.writeFileSync(tmp, buf)
      fs.renameSync(tmp, path.join(thumbDir, key + ext))
      index().add(key + ext)
    } catch {
      try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    }
  }

  // A file that cannot be read right now is not a file that can never be
  // read: /api/upload streams into public/uploads, so EBUSY/EPERM means
  // "mid-write", and a permanent marker would blank that tile for the rest
  // of the session. Everything else gets a longer, still-temporary marker.
  const negative = new Map<string, number>()
  const NEG_BUSY_MS = 60_000
  const NEG_FAIL_MS = 10 * 60_000

  // De-dupe concurrent generation of the same key, and cap how many encodes
  // run at once regardless of how many tiles scroll into view.
  const jobs = new Map<string, Promise<Buffer | null>>()
  const MAX_JOBS = 8
  let jobsRunning = 0
  const jobWaiters: (() => void)[] = []
  async function acquire(): Promise<void> {
    if (jobsRunning >= MAX_JOBS) await new Promise<void>(r => jobWaiters.push(r))
    jobsRunning++
  }
  function release(): void {
    jobsRunning--
    const next = jobWaiters.shift()
    if (next) next()
  }

  function encodeThumb(abs: string, key: string): Promise<Buffer | null> {
    let job = jobs.get(key)
    if (job) return job
    job = (async () => {
      await acquire()
      try {
        const s = sharpMod
        if (!s) return null
        const buf: Buffer = await s(abs)
          .rotate()                                    // honour EXIF orientation
          .resize({ width: THUMB_W, withoutEnlargement: true })
          .jpeg({ quality: 72, mozjpeg: true })
          .toBuffer()
        writeThumb(key, '.jpg', buf)
        return buf
      } catch (err) {
        const code = (err as { code?: string } | null)?.code
        const busy = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
        negative.set(key, Date.now() + (busy ? NEG_BUSY_MS : NEG_FAIL_MS))
        return null
      } finally {
        release()
      }
    })().finally(() => { jobs.delete(key) })
    jobs.set(key, job)
    return job
  }

  /** A listing url back to a path on disk, for POSTed model posters. */
  function absFromUrl(u: string): string | null {
    if (!u.startsWith('/')) return null
    if (u.startsWith('/api/file')) {
      const p = new URL(u, 'http://x').searchParams.get('path')
      return p && path.isAbsolute(p) ? p : null
    }
    try {
      const rel = u.split('?')[0].slice(1).split('/').map(decodeURIComponent).join(path.sep)
      return path.resolve(publicDir, rel)
    } catch { return null }
  }

  return {
    name: 'browse-api',
    configureServer(server) {
      // Settles long before the app's first listing request.
      void initSharp()

      server.middlewares.use('/api/browse', (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        const url = new URL(req.url ?? '', 'http://x')
        const raw = url.searchParams.get('dir') || 'public/uploads'
        const dir = path.isAbsolute(raw) ? raw : path.resolve(__dirname, raw)
        if (isUncPath(raw) || isUncPath(dir)) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Not a directory', dir }))
          return
        }
        try {
          if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
            res.statusCode = 404
            res.end(JSON.stringify({ error: 'Not a directory', dir }))
            return
          }
          const entries = fs.readdirSync(dir, { withFileTypes: true })
          const files = entries
            .filter(e => e.isFile() && MEDIA.test(e.name))
            .slice(0, 2000)
            .map(e => {
              const full = path.join(dir, e.name)
              const rel = path.relative(publicDir, full)
              // Inside public/ → the dev server already serves it directly.
              const servable = !rel.startsWith('..') && !path.isAbsolute(rel)
              let size = 0
              let mtimeMs = 0
              // One stat, both facts — mtime is what makes a thumbnail
              // cache key self-invalidating when the file is replaced.
              try { const st = fs.statSync(full); size = st.size; mtimeMs = st.mtimeMs } catch { /* ignore */ }
              const kind = kindOf(e.name)

              // A real folder on a real disk contains `shot #2.png`, and an
              // unencoded '#' truncates the url at the fragment — the tile
              // silently 404s. So encode per SEGMENT (separators survive,
              // spaces and unicode round-trip).
              //
              // That is still not enough for the reserved set. Vite's static
              // middleware decodes with decodeURI, which by definition
              // leaves `;/?:@&=+$,#` escaped, so a file called `a&b.png`
              // arrives as a lookup for the literal name `a%26b.png` and
              // falls through to index.html — measured, not assumed. Those
              // names go through /api/file instead, where the name is a
              // query parameter and comes back exactly as it went in.
              const encodable = !rel.split(path.sep).some(seg => /[;/?:@&=+$,#]/.test(seg))
              const url = servable && encodable
                ? '/' + rel.split(path.sep).map(encodeUrlParam).join('/')
                : `/api/file?path=${encodeUrlParam(full)}`

              // The client is told a thumbnail URL, never how one is keyed:
              // `v` is only there so the browser cache turns over when the
              // file changes. A thumb is offered when the bytes already
              // exist on disk (any kind, including model posters the
              // browser handed back), or when sharp can make one on demand.
              const key = thumbKey(full, mtimeMs, size, THUMB_W)
              const canMake = !!sharpMod && kind === 'image'
              const thumb = (canMake || cachedThumb(key))
                ? `/api/thumb?path=${encodeUrlParam(full)}&v=${Math.round(mtimeMs)}-${size}&w=${THUMB_W}`
                : null

              return { name: e.name, kind, size, mtimeMs, url, thumb }
            })
          const dirs = entries.filter(e => e.isDirectory() && !e.name.startsWith('.'))
            .map(e => ({ name: e.name, path: path.join(dir, e.name) }))
          res.end(JSON.stringify({
            dir, parent: path.dirname(dir), dirs, files,
            caps: { thumbs: !!sharpMod },
          }))
        } catch (err) {
          res.statusCode = 500
          res.end(JSON.stringify({ error: String(err) }))
        }
      })

      // Stream a single file from anywhere on disk (see above).
      //
      // This is also what the desktop app STORES for a file dropped from
      // Explorer — referenced in place, not copied — so it has to behave
      // like a real static server: ranges (a <video> cannot seek without
      // 206), Content-Length, revalidation, and never taking the dev server
      // down because a file is locked.
      server.middlewares.use('/api/file', (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.statusCode = 405
          res.setHeader('Allow', 'GET, HEAD')
          res.end()
          return
        }
        const p = new URL(req.url ?? '', 'http://x').searchParams.get('path')
        // Absolute only: a relative path would resolve against the server's
        // cwd. No UNC (see isUncPath). Media kinds only (see diskUrl.ts).
        if (!p || !path.isAbsolute(p) || isUncPath(p) || !isServableDiskPath(p)) {
          res.statusCode = 404
          res.end('not found')
          return
        }

        // Open BEFORE any header is written, so a locked or vanished file
        // is a clean status code rather than an unhandled stream 'error'
        // (which kills the Vite process, and the desktop session with it).
        let fd = -1
        let st: fs.Stats
        let real: string
        try {
          fd = fs.openSync(p, 'r')
          st = fs.fstatSync(fd)
          // The allowlist is re-checked against the file actually opened: an
          // 8.3 short name (NOTES~1.PNG for notes.pngx) or a symlink can make
          // the requested string look like media when the file is not.
          real = fs.realpathSync.native(p)
        } catch (err) {
          if (fd !== -1) try { fs.closeSync(fd) } catch { /* ignore */ }
          const code = (err as { code?: string } | null)?.code
          res.statusCode = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' ? 503 : 404
          res.end()
          return
        }
        if (!st.isFile() || !isServableDiskPath(real)) {
          fs.closeSync(fd)
          res.statusCode = 404
          res.end('not found')
          return
        }

        const ext = path.extname(p).toLowerCase()
        const types: Record<string, string> = {
          '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg',
          '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
          '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
          '.tif': 'image/tiff', '.tiff': 'image/tiff', '.heic': 'image/heic', '.jxl': 'image/jxl',
          '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
          '.mkv': 'video/x-matroska', '.ogv': 'video/ogg',
          '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
          '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
          '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
        }
        const etag = `W/"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`
        res.setHeader('Content-Type', types[ext] ?? 'application/octet-stream')
        res.setHeader('Accept-Ranges', 'bytes')
        res.setHeader('ETag', etag)
        res.setHeader('Last-Modified', st.mtime.toUTCString())
        // Revalidate every time: the url IS the path, so a file re-exported
        // in place must not show stale bytes. The ETag keeps that cheap.
        res.setHeader('Cache-Control', 'no-cache')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        // An SVG opened as a document must not run script on this origin.
        res.setHeader('Content-Security-Policy', 'sandbox')
        if (req.headers['if-none-match'] === etag) {
          fs.closeSync(fd)
          res.statusCode = 304
          res.end()
          return
        }

        // One range, `bytes=a-b`, `bytes=a-` or suffix `bytes=-n` — what a
        // <video> sends. Anything else (multi-range) gets the whole file.
        // GET only: a Range on HEAD must be ignored (RFC 9110 §14.2).
        let start = 0
        let end = st.size - 1
        const range = req.headers.range
        const m = typeof range === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null
        if (req.method === 'GET' && m && (m[1] || m[2])) {
          if (m[1]) {
            start = Number(m[1])
            if (m[2]) end = Math.min(Number(m[2]), st.size - 1)
          } else {
            start = Math.max(0, st.size - Number(m[2]))
          }
          if (start > end || start >= st.size) {
            fs.closeSync(fd)
            res.statusCode = 416
            res.setHeader('Content-Range', `bytes */${st.size}`)
            res.end()
            return
          }
          res.statusCode = 206
          res.setHeader('Content-Range', `bytes ${start}-${end}/${st.size}`)
        }
        res.setHeader('Content-Length', String(st.size === 0 ? 0 : end - start + 1))
        if (req.method === 'HEAD' || st.size === 0) {
          fs.closeSync(fd)
          res.end()
          return
        }
        // pipeline() closes the fd when the client aborts (routine while
        // scrubbing) or the read fails, instead of leaking it or throwing.
        //
        // A file that SHRANK after the fstat (re-exported in place mid-play)
        // ends the stream early, but Node still counts the response as
        // complete and keeps the socket alive: the <video> would wait ~5 s
        // for bytes that never come. Kill the socket so it re-requests now.
        // (res.destroy() is a no-op once the response has finished.)
        const rs = fs.createReadStream('', { fd, start, end })
        pipeline(rs, res, () => {
          if (rs.bytesRead !== end - start + 1) req.socket.destroy()
        })
      })

      // GET  /api/thumb?path=…&v=…&w=384 — a small copy of one file.
      // POST /api/thumb {url|path, dataUrl} — file a poster the browser
      //      rendered, so the next session never loads that model again.
      //
      // PULL-BASED, always: a thumbnail exists because a browser asked for
      // that exact URL. Nothing here walks a directory or pre-warms one.
      // Eagerly touching every file in a folder is the exact bug class that
      // made the pool unusable, and it does not become acceptable just
      // because it moved to the server.
      server.middlewares.use('/api/thumb', (req, res) => {
        if (req.method === 'POST') {
          let body = ''
          let bytes = 0
          let dead = false
          req.on('data', (c: Buffer) => {
            if (dead) return
            bytes += c.length
            if (bytes > 8 * 1024 * 1024) {
              dead = true
              res.statusCode = 413
              res.end('{}')
              req.destroy()
              return
            }
            body += c.toString('utf-8')
          })
          req.on('end', () => {
            if (dead) return
            res.setHeader('Content-Type', 'application/json')
            void (async () => {
              try {
                const data = JSON.parse(body) as { url?: string; path?: string; dataUrl?: string }
                const abs = data.path && path.isAbsolute(data.path)
                  ? data.path
                  : absFromUrl(data.url ?? '')
                const dataUrl = data.dataUrl ?? ''
                if (!abs || isUncPath(abs) || !fs.existsSync(abs) || !fs.statSync(abs).isFile() ||
                    !dataUrl.startsWith('data:image/')) {
                  res.statusCode = 400
                  res.end(JSON.stringify({ error: 'bad request' }))
                  return
                }
                const st = fs.statSync(abs)
                const key = thumbKey(abs, st.mtimeMs, st.size, THUMB_W)
                if (cachedThumb(key)) { res.end(JSON.stringify({ ok: true, cached: true })); return }

                const raw = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
                if (sharpMod) {
                  // Transcoding is worth it (a 512×384 poster PNG is ~200 KB
                  // against ~20 KB of JPEG) but is never required: without
                  // sharp the poster is filed verbatim and serves fine.
                  await acquire()
                  try {
                    const buf: Buffer = await sharpMod(raw)
                      .resize({ width: THUMB_W, withoutEnlargement: true })
                      .jpeg({ quality: 72, mozjpeg: true })
                      .toBuffer()
                    writeThumb(key, '.jpg', buf)
                  } catch {
                    writeThumb(key, '.png', raw)
                  } finally {
                    release()
                  }
                } else {
                  writeThumb(key, '.png', raw)
                }
                res.end(JSON.stringify({ ok: true }))
              } catch {
                res.statusCode = 400
                res.end(JSON.stringify({ error: 'bad request' }))
              }
            })()
          })
          return
        }

        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.statusCode = 405
          res.end('method not allowed')
          return
        }

        const p = new URL(req.url ?? '', 'http://x').searchParams.get('path')
        if (!p || !path.isAbsolute(p) || isUncPath(p) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
          res.statusCode = 404
          res.end('not found')
          return
        }
        // `w` rides along in the url for legibility and cache-busting, but
        // the server pins the width: one width means one cache entry per
        // file, and flipping a size chip never triggers a re-encode pass.
        const st = fs.statSync(p)
        const key = thumbKey(p, st.mtimeMs, st.size, THUMB_W)

        const hit = cachedThumb(key)
        if (hit) {
          // The key contains mtime and size, so a hit can never be stale —
          // a changed file is a different url.
          res.setHeader('Content-Type', hit.endsWith('.png') ? 'image/png' : 'image/jpeg')
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
          // pipeline, not .pipe(): a cache file deleted or locked after the
          // lookup must fail this response, not crash the dev server.
          pipeline(fs.createReadStream(hit), res, () => {})
          return
        }

        const until = negative.get(key)
        if (until && Date.now() < until) { res.statusCode = 404; res.end('no thumb'); return }
        if (until) negative.delete(key)

        // Only stills can be encoded here. Models and video have no
        // server-side path — a model's thumbnail arrives by POST, from the
        // one place that can actually draw it.
        if (!sharpMod || !IMAGE.test(p)) { res.statusCode = 404; res.end('no thumb'); return }

        void encodeThumb(p, key).then(buf => {
          if (!buf) {
            // 404 rather than an error page: the client's onError falls
            // back to the original file, so a failure costs a tile its
            // small copy, never its picture.
            res.statusCode = 404
            res.end('no thumb')
            return
          }
          res.setHeader('Content-Type', 'image/jpeg')
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
          res.end(buf)
        })
      })
    },
  }
}

/** Vite plugin: GET /api/ping — "this is VidBars", for the desktop shell's
 *  readiness check. Deliberately trivial: the obvious alternatives
 *  (snapshot listing) read gigabytes and time the probe out. */
function pingApi(): Plugin {
  return {
    name: 'ping-api',
    configureServer(server) {
      server.middlewares.use('/api/ping', (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ app: 'vidbars' }))
      })
    },
  }
}

/** Vite plugin: POST /api/agent {op, args} — the doorway an agent (Claude,
 *  through agent/vidbars-mcp.mjs) works through. The request is passed to
 *  the open VidBars window over the dev server's own socket and that
 *  window's answer is sent back (src/utils/agentDoor.ts does the work, and
 *  decides what may be asked: read cards, deal new ones, nothing else).
 *  Local only: a web page cannot use it, because it needs a header a page
 *  may not send across sites, and any Origin but our own is refused. */
function agentApi(): Plugin {
  type Client = { send: (event: string, data?: unknown) => void }
  return {
    name: 'agent-api',
    configureServer(server) {
      // The windows that have said hello, newest last.
      const windows: { client: Client; desktop: boolean }[] = []
      const waiting = new Map<string, (reply: { ok: boolean; result?: unknown; error?: string }) => void>()
      const live = () => {
        const open = server.ws.clients as unknown as Set<Client>
        for (let i = windows.length - 1; i >= 0; i--) if (!open.has(windows[i].client)) windows.splice(i, 1)
        // The desktop window is the one Brian works in; a browser tab is second best.
        return [...windows].reverse().find(w => w.desktop) ?? windows[windows.length - 1] ?? null
      }
      server.ws.on('vidbars:agent-hello', (data: { desktop?: boolean }, client: Client) => {
        const at = windows.findIndex(w => w.client === client)
        if (at >= 0) windows.splice(at, 1)
        windows.push({ client, desktop: !!data?.desktop })
      })
      server.ws.on('vidbars:agent-done', (data: { id: string; ok: boolean; result?: unknown; error?: string }) => {
        const done = waiting.get(data?.id)
        if (done) { waiting.delete(data.id); done(data) }
      })
      server.middlewares.use('/api/agent', (req, res) => {
        const send = (code: number, body: unknown) => {
          res.statusCode = code
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(body))
        }
        const origin = req.headers.origin
        if (req.method !== 'POST' || req.headers['x-vidbars-agent'] !== '1'
          || (origin && origin !== `http://${req.headers.host}`)) return send(403, { ok: false, error: 'Not allowed.' })
        let raw = ''
        req.on('data', c => { raw += c; if (raw.length > 2_000_000) req.destroy() })
        req.on('end', async () => {
          let body: { op?: string; args?: unknown; agent?: unknown }
          try { body = JSON.parse(raw) } catch { return send(400, { ok: false, error: 'Bad request.' }) }
          let target = live()
          if (!target) {
            // The server may have restarted under an open window: ask who is there.
            server.ws.send('vidbars:agent-who', {})
            await new Promise(r => setTimeout(r, 700))
            target = live()
          }
          if (!target) return send(503, { ok: false, error: 'VidBars is not open. Start VidBars, then try again.' })
          const id = crypto.randomUUID()
          const timer = setTimeout(() => {
            if (waiting.delete(id)) send(504, { ok: false, error: 'VidBars did not answer in time.' })
          }, 20_000)
          waiting.set(id, reply => { clearTimeout(timer); send(200, reply) })
          target.client.send('vidbars:agent-do', { id, op: body.op, args: body.args ?? {}, agent: typeof body.agent === 'string' ? body.agent : '' })
        })
      })
    },
  }
}

/** Vite plugin: POST /api/agent-chat {text, session?} — the chat box inside
 *  VidBars (src/utils/agentChat.ts, Brian 2026-11-18). Each message runs
 *  Claude Code on this PC (`claude -p`), signed in as the artist already is:
 *  his plan, no key, no other billing (an API key in the environment is
 *  withheld so it can never be charged). Claude is given the VidBars
 *  connector (agent/vidbars-mcp.mjs) and only the tools agent/chat/
 *  settings.json allows; its standing brief is agent/chat/CLAUDE.md. What
 *  Claude prints (stream-json, one event a line) is passed straight back
 *  as the answer's body. Closing the request stops it. A conversation is
 *  continued by its session id (Claude Code keeps them on this PC).
 *  Local only, as /api/agent is. */
function agentChatApi(): Plugin {
  const chatDir = path.resolve(__dirname, 'agent/chat')
  const q = (s: string) => `"${s.replace(/"/g, '')}"`
  /** The Claude Code command: VIDBARS_CLAUDE when set, else the usual install
   *  spots (it is often installed but not on PATH), else plain `claude`. */
  const claudeCmd = (): string => {
    const named = process.env.VIDBARS_CLAUDE
    const home = os.homedir()
    const isFile = (f: string) => { try { return fs.statSync(f).isFile() } catch { return false } }
    // A bare command name is trusted; a path must still be there. The Claude
    // desktop app replaces its own copy of Claude Code when it updates
    // (claude-code\<version>\<hash>\claude.exe), which leaves a path taken
    // when VidBars started pointing at nothing.
    if (named && (!/[\\/]/.test(named) || isFile(named.replace(/"/g, '')))) return named
    if (process.platform === 'win32') {
      // The copy that comes with the Claude desktop app, newest first.
      const root = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Claude-Data')
      const dirs = (d: string) => { try { return fs.readdirSync(d).map(n => path.join(d, n)) } catch { return [] as string[] } }
      const found = dirs(root).flatMap(p => dirs(path.join(p, 'claude-code'))).flatMap(dirs)
        .map(d => path.join(d, 'claude.exe')).filter(isFile)
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
      if (named && found[0]) return q(found[0])
      if (found[0] && !isFile(path.join(home, '.local', 'bin', 'claude.exe'))) return q(found[0])
    }
    const spots: string[] = process.platform === 'win32'
      ? [
        path.join(home, '.local', 'bin', 'claude.exe'),
        path.join(home, '.claude', 'local', 'claude.exe'),
        path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'claude.cmd'),
        path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'claude', 'claude.exe'),
        path.join(path.dirname(process.execPath), 'claude.cmd'),
      ]
      : [
        path.join(home, '.local', 'bin', 'claude'),
        path.join(home, '.claude', 'local', 'claude'),
        '/usr/local/bin/claude', '/opt/homebrew/bin/claude',
      ]
    for (const f of spots) { try { if (fs.statSync(f).isFile()) return q(f) } catch { /* not there */ } }
    return 'claude'
  }
  return {
    name: 'agent-chat-api',
    configureServer(server) {
      const running = new Set<ChildProcess>()
      const kill = (child: ChildProcess) => {
        if (child.exitCode != null || !child.pid) return
        // Windows: the shell is the child; take what it started down too.
        if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
        else child.kill('SIGTERM')
      }
      server.httpServer?.once('close', () => running.forEach(kill))
      server.middlewares.use('/api/agent-chat', (req, res) => {
        const origin = req.headers.origin
        if (req.method !== 'POST' || req.headers['x-vidbars-agent'] !== '1'
          || (origin && origin !== `http://${req.headers.host}`)) {
          res.statusCode = 403
          res.end('Not allowed.')
          return
        }
        let raw = ''
        req.on('data', c => { raw += c; if (raw.length > 2_000_000) req.destroy() })
        req.on('end', () => {
          let body: { text?: string; session?: string; agent?: string }
          try { body = JSON.parse(raw) } catch { res.statusCode = 400; res.end('Bad request.'); return }
          const text = String(body.text ?? '').trim()
          const session = typeof body.session === 'string' && /^[0-9a-f-]{8,64}$/i.test(body.session) ? body.session : ''
          // Speaking for a Krea bot: its id, so VidBars moves that bot's pointer.
          const agent = typeof body.agent === 'string' && /^[0-9a-f-]{8,64}$/i.test(body.agent) ? body.agent : ''
          if (!text) { res.statusCode = 400; res.end('Nothing to send.'); return }

          let allowed = ['mcp__vidbars']
          try {
            const st = JSON.parse(fs.readFileSync(path.join(chatDir, 'settings.json'), 'utf-8'))
            if (Array.isArray(st.allowedTools)) allowed = st.allowedTools.map(String).filter((t: string) => /^[\w.:*() -]+$/.test(t))
          } catch { /* the default */ }
          // A claude.ai connector's tools are named after it, and the name's
          // letter case has changed under us (Krea became krea): each one
          // allowed is allowed as written, all lower case, and capitalised.
          allowed = [...new Set(allowed.flatMap(t => {
            const m = /^(mcp__claude_ai_)([A-Za-z])(\w*?)(__.*)?$/.exec(t)
            if (!m) return [t]
            const rest = m[3], tail = m[4] ?? ''
            return [t, m[1] + m[2].toLowerCase() + rest.toLowerCase() + tail, m[1] + m[2].toUpperCase() + rest.toLowerCase() + tail, m[1] + m[2].toUpperCase() + rest + tail]
          }))]
          // The connector, for this run: this Node, this copy of the file, this server's port.
          const port = (server.httpServer?.address() as { port?: number } | null)?.port ?? 5173
          const runDir = path.join(os.tmpdir(), 'vidbars-agent')
          fs.mkdirSync(runDir, { recursive: true })
          const mcpFile = path.join(runDir, `mcp-${port}${agent ? `-${agent}` : ''}.json`)
          fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { vidbars: {
            command: process.execPath, args: [path.resolve(__dirname, 'agent/vidbars-mcp.mjs')], env: { VIDBARS_PORT: String(port), ...(agent ? { VIDBARS_AGENT: agent } : {}) },
          } } }))
          const args = ['-p', '--output-format', 'stream-json', '--verbose',
            '--mcp-config', q(mcpFile), '--allowedTools', q(allowed.join(',')),
            ...(session ? ['--resume', session] : [])]
          const env = { ...process.env }
          delete env.ANTHROPIC_API_KEY
          delete env.ANTHROPIC_AUTH_TOKEN
          // One command line through the shell: on Windows `claude` is a .cmd.
          const child = spawn(`${claudeCmd()} ${args.join(' ')}`, {
            cwd: chatDir, env, shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
          })
          running.add(child)
          res.statusCode = 200
          res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
          res.setHeader('Cache-Control', 'no-cache')
          const line = (o: unknown) => { if (!res.writableEnded) res.write(JSON.stringify(o) + '\n') }
          let errText = ''
          child.stdout!.on('data', d => { if (!res.writableEnded) res.write(d) })
          child.stderr!.on('data', d => { errText = (errText + String(d)).slice(-2000) })
          child.on('error', () => { line({ type: 'vidbars_error', error: 'Claude Code could not be started on this PC.' }) })
          child.on('close', code => {
            running.delete(child)
            if (code) {
              const missing = /not recognized|not found|ENOENT/i.test(errText)
              line({ type: 'vidbars_error', error: missing
                ? 'Claude Code is not installed on this PC (the "claude" command was not found).'
                : (errText.trim().split('\n').pop() || `Claude Code stopped (${code}).`) })
            }
            res.end()
          })
          res.on('close', () => kill(child))
          child.stdin!.on('error', () => { /* it closed first */ })
          child.stdin!.end(text)
        })
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pingApi(), agentApi(), agentChatApi(), fileUploadApi(), userTemplatesApi(), snapshotsApi(), libraryApi(), browseApi()],
})
