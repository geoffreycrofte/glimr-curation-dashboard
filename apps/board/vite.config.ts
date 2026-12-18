import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'

/**
 * Each build has an id: baked into the app and written to /version.json. The running app
 * reads that file now and then; a different id means a new version is deployed
 * (lib/app-update.ts).
 */
const BUILD_ID = Date.now().toString(36)

function buildVersion(): Plugin {
  return {
    name: 'glimr-build-version',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ build: BUILD_ID }),
      })
    },
  }
}

export default defineConfig({
  plugins: [vue(), buildVersion()],
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  server: {
    port: 5173,
    // The API, the public feeds and the MCP server run with `wrangler dev` (apps/api);
    // same origin in production.
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/feeds': 'http://127.0.0.1:8787',
      '/mcp': 'http://127.0.0.1:8787',
      '/.well-known/oauth-protected-resource': 'http://127.0.0.1:8787',
    },
  },
})
