import { build } from 'vite'
import { examples, initialState } from '../server/seed.mjs'

// Only ship the built-in samples. No local database or credentials are read.
const samples = examples.map(([kind, title, content]) => ({
  kind,
  title,
  seed: initialState(title, content).toString('base64'),
}))
await build({
  base: './',
  envFile: false,
  configFile: false,
  define: { __OWL_SAMPLES__: JSON.stringify(samples) },
  plugins: [
    {
      name: 'owl-demo-entry',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          return html
            .replace('/src/standalone.ts', '/src/demo.tsx')
            .replace('OwlOffice · 文档', 'OwlOffice 协同文档 · 在线体验')
        },
      },
    },
  ],
  build: { outDir: 'dist-demo', target: 'esnext' },
})
