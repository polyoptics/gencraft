// preload.cjs — the only surface the app sees of the desktop.
//
// Exposed as `window.vidbarsDesktop`, typed in src/types/desktop.d.ts. Its
// ABSENCE is how the app knows it is running in a plain browser, so every
// caller must treat it as optional. Keep this list short: each entry is a
// capability a web page could not otherwise have.

const { contextBridge, ipcRenderer, webUtils } = require('electron')

// Drag-out is ARMED by a real (trusted) dragstart and spent by the first
// startMediaDrag after it. An OS drag begun with the mouse button already
// up drops at once onto whatever is under the cursor, so a call no real
// gesture started — any script on the page — must do nothing. This capture
// listener is registered before any page script, so it sees the event first.
let armedAt = -1
window.addEventListener('dragstart', e => { if (e.isTrusted) armedAt = performance.now() }, true)

// True while our own drag is out, so the page can ignore it coming back:
// released over VidBars it would otherwise be imported as a duplicate.
let draggingOut = false
ipcRenderer.on('vb:drag-out-done', () => {
  // The page's drop event and this message travel different pipes.
  setTimeout(() => { draggingOut = false }, 300)
})

contextBridge.exposeInMainWorld('vidbarsDesktop', {
  platform: process.platform,

  /** The real path of a File from a drop or <input type=file>; '' when the
   *  File did not come from disk (a pasted image, a generated blob). */
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) } catch { return '' }
  },

  /** Open Explorer / Finder with the file selected. */
  revealPath: (p) => ipcRenderer.invoke('vb:reveal', p),

  /** Open in the OS default app. Resolves '' on success, else a message. */
  openPath: (p) => ipcRenderer.invoke('vb:open', p),

  /** Put the path on the clipboard, for an upload box's file dialog. */
  copyPath: (p) => ipcRenderer.invoke('vb:copy-path', p),

  exists: (p) => ipcRenderer.invoke('vb:exists', p),

  /** The file on disk behind a STORED media value ('/api/file?path=…',
   *  '/uploads/x.png'), as { path, exists } — or null when it has none
   *  (mediaref:, data:, http). */
  resolveMedia: (url) => ipcRenderer.invoke('vb:resolve-media', url),

  /** True when a dropped file can be referenced in place: a media file
   *  that exists and is not a temp copy (zip / email drags). */
  isStablePath: (p) => ipcRenderer.invoke('vb:stable-path', p),

  /** Drag the files behind STORED media values out of the app — into a
   *  website's upload box or another program. Call from a dragstart handler
   *  after e.preventDefault(); main resolves the urls, so there is nothing
   *  to await. Ignored unless a real dragstart just happened (see armedAt). */
  startMediaDrag: (urls) => {
    if (armedAt < 0 || performance.now() - armedAt > 250) return
    armedAt = -1
    draggingOut = true
    ipcRenderer.send('vb:start-drag-media', urls)
  },

  /** True while a drag this window started is still out (and briefly
   *  after): a drop arriving then is our own file coming back. */
  isDraggingOut: () => draggingOut,

  /** Warm the drag image (the file's own thumbnail). Call on hover: the
   *  drag itself cannot wait for it. */
  prepareDragIcon: (url) => ipcRenderer.invoke('vb:prepare-drag', url),

  /** Save an image the app made (a PNG/JPEG data url) as a real file in
   *  Pictures — kind 'context-sheet' or 'effect' picks the folder; 'drag'
   *  is a drag-out copy in the app's own Drag Cache, pruned to a budget.
   *  Never overwrites. Resolves { path } of the file written, or { error }. */
  saveImage: (kind, name, dataUrl) => ipcRenderer.invoke('vb:save-image', kind, name, dataUrl),

  /** A movie, sound or 3D model kept inside the project, written to the
   *  Drag Cache so it can be dragged out. `ext` from a fixed list; `bytes`
   *  the file as it is. Resolves { path } or { error }. */
  saveDragMedia: (name, ext, bytes) => ipcRenderer.invoke('vb:save-drag-media', name, ext, bytes),

  /** Depth / Segment: run sketchLook's depth or matte tool on pictures
   *  (data urls; several = a short sequence). Resolves { frames } for depth,
   *  { objects: { name: [...] } } for segment, or { error }; with `log`. */
  capture: (rect, max) => ipcRenderer.invoke('vb:capture', rect, max),
  sketchRun: (job) => ipcRenderer.invoke('vb:sketch-run', job),
  sketchClip: (u) => ipcRenderer.invoke('vb:sketch-clip', u),
  sketchClipFrames: (c) => ipcRenderer.invoke('vb:sketch-clip-frames', c),
  sketchBakeFrame: (bake, i, dataUrl) => ipcRenderer.invoke('vb:sketch-bake-frame', bake, i, dataUrl),
  sketchBakeDrop: (bake) => ipcRenderer.invoke('vb:sketch-bake-drop', bake),
  sketchBakeEncode: (bake, c, name, opts) => ipcRenderer.invoke('vb:sketch-bake-encode', bake, c, name, opts),

  /** A run of shots as one MP4 in Videos\\VidBars Movies: open it with its
   *  parts ([{ url, still, in, len }], stored urls), make each part, then
   *  close it under a name. Resolves { id, w, h, fps }, {}, { path }; or { error }. */
  cutMovieOpen: (parts, aspect) => ipcRenderer.invoke('vb:cut-movie-open', parts, aspect),
  cutMoviePart: (id, i) => ipcRenderer.invoke('vb:cut-movie-part', id, i),
  cutMovieClose: (id, name) => ipcRenderer.invoke('vb:cut-movie-close', id, name),
  cutMovieDrop: (id) => ipcRenderer.invoke('vb:cut-movie-drop', id),

  /** The standalone look renderer (electron/lookRender.cjs): hand it a job, stop one, read how a Film Look
   *  tool's jobs stand and how far its shots are drawn on disk, the frames kept for a shot and look. */
  lookRenderStart: (job) => ipcRenderer.invoke('vb:look-render-start', job),
  lookRenderStop: (id) => ipcRenderer.invoke('vb:look-render-stop', id),
  lookRenderState: (nodeId, list) => ipcRenderer.invoke('vb:look-render-state', nodeId, list),
  lookRenderFrames: (engine, look) => ipcRenderer.invoke('vb:look-render-frames', engine, look),
  lookRenderKeep: (engine, look, frame, dataUrl) => ipcRenderer.invoke('vb:look-render-keep', engine, look, frame, dataUrl),
  lookRenderFirst: (id, key) => ipcRenderer.invoke('vb:look-render-first', id, key),
  lookRenderCollected: (id) => ipcRenderer.invoke('vb:look-render-collected', id),
  lookRenderResume: () => ipcRenderer.invoke('vb:look-render-resume'),

  /** The Film Look panel: is the look mixer's server up, and its address. */
  mixerStatus: () => ipcRenderer.invoke('vb:mixer-status'),

  /** Start the look mixer, or use the one running. Resolves { url } when its
   *  page can be shown, or { error, log }. */
  mixerStart: () => ipcRenderer.invoke('vb:mixer-start'),

  /** The shot, frame and look the mixer's page is showing, or null. */
  mixerView: () => ipcRenderer.invoke('vb:mixer-view'),

  /** One frame with this look, as a PNG data url: { url }, { loading: true }
   *  while the shot loads, or { error }. */
  mixerFrame: (job) => ipcRenderer.invoke('vb:mixer-frame', job),

  /** Drive the mixer's page from the canvas: 'shots' lists what it can mix,
   *  'embed' hides its own whole-film strip, 'use' selects these shots, 'sel' says which are,
   *  'go' goes to one. Shot names only. */
  mixerCall: (op, clips) => ipcRenderer.invoke('vb:mixer-call', op, clips),

  /** A shot's thumbnail as a data url, or null. */
  mixerThumb: (seg) => ipcRenderer.invoke('vb:mixer-thumb', seg),
})
