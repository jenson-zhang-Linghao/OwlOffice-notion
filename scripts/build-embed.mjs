import { build } from 'vite'

await build({
  base: './',
  envFile: false,
  configFile: false,
  define: { __OWL_SAMPLES__: '[]' },
  plugins: [{
    name: 'owl-embed-entry',
    transformIndexHtml: {
      order: 'pre',
      handler: html => html.replace('/src/standalone.ts', '/src/embed.tsx'),
    },
  }],
  build: { outDir: 'dist-embed', target: 'esnext', license: { fileName: 'THIRD-PARTY-LICENSES.md' } },
})
