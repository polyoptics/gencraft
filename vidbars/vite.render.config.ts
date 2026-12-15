// The standalone look renderer's own dev server (electron/lookRender.cjs starts it): the same app code and the
// same /api/file and /uploads as VidBars, on a port of its own, so a render goes on with VidBars closed.
// Nothing is watched or hot-reloaded: a render finishes on the code it started with, also when the files are
// updated under it. It goes when the renderer that started it does.
import { mergeConfig, type Plugin } from 'vite'
import base from './vite.config'

function goesWithRenderer(): Plugin {
  return {
    name: 'goes-with-renderer',
    configureServer() {
      const pid = Number(process.env.VIDBARS_RENDER_PID)
      if (!pid) return
      setInterval(() => {
        try { process.kill(pid, 0) } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EPERM') process.exit(0) }
      }, 4000).unref()
    },
  }
}

export default mergeConfig(base, {
  cacheDir: 'node_modules/.vite-render',
  server: { hmr: false, watch: null, host: '127.0.0.1' },
  plugins: [goesWithRenderer()],
})
