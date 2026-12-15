// lookRenderPreload.cjs — what the standalone renderer's page (src/render/lookRenderPage.ts) sees of its
// program (lookRender.cjs). The drawing tools under the same names VidBars' own window has them, so the same
// drawing code runs unchanged, and the four calls a render adds.

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('vidbarsDesktop', {
  platform: process.platform,
  sketchRun: (job) => ipcRenderer.invoke('lr:sketch-run', job),
  sketchClip: (u) => ipcRenderer.invoke('lr:sketch-clip', u),
  sketchClipFrames: (c) => ipcRenderer.invoke('lr:sketch-clip-frames', c),
  lrOpen: (id, meta) => ipcRenderer.invoke('lr:open', id, meta),
  lrFrame: (id, frame, dataUrl) => ipcRenderer.invoke('lr:frame', id, frame, dataUrl),
  lrNote: (id, note) => ipcRenderer.send('lr:note', id, note),
  lrEnds: (id, end) => ipcRenderer.send('lr:ends', id, end),
})
