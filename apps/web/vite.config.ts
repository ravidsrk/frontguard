import { defineConfig } from 'vitest/config'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

// TanStack Start (Vite + TanStack Router) configured to run on Cloudflare Workers.
// The tanstackStart() plugin generates src/routeTree.gen.ts on first run.
const isTest = !!process.env.VITEST

// Cloudflare serves the file of a folder at the folder's address. The dev server has to be told.
const sampleReport: Plugin = {
  name: 'sample-report',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url === '/sample-report/') req.url += 'index.html'
      next()
    })
  },
}

export default defineConfig(({ command }) => ({
  server: {
    host: '0.0.0.0',
    port: Number(process.env.PORT) || 3000,
    allowedHosts: ['.aq.dev'],
  },
  build: {
    // The first versions with light-dark(). For older ones the build turns it into variables that are
    // worked out once for the whole page, and dark sections on a light page lose their colors.
    cssTarget: ['chrome123', 'edge123', 'firefox120', 'safari17.5'],
  },
  plugins: [
    ...(isTest || command !== 'build'
      ? []
      : [cloudflare({ viteEnvironment: { name: 'ssr' } })]),
    sampleReport,
    tanstackStart(),
    viteReact(),
  ],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: true,
  },
}))