import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'

function productNameHtml(name: string): Plugin {
  return {
    name: 'openqomu-product-name',
    transformIndexHtml(html) {
      return html.replaceAll('%OPENQOMU_PRODUCT_NAME%', name)
    },
  }
}

// https://vite.dev/config/
// `VITE_BASE_PATH` permite publicar en un subdirectorio (GitHub Pages, por ejemplo).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const productName = (env.VITE_PRODUCT_NAME || process.env.VITE_PRODUCT_NAME || 'openQomu').trim() || 'openQomu'
  const base = (env.VITE_BASE_PATH || process.env.VITE_BASE_PATH || '/').trim() || '/'
  return {
    base,
    plugins: [react(), tailwindcss(), productNameHtml(productName)],
    resolve: {
      alias: {
        '@': path.resolve(process.cwd(), './src'),
      },
    },
    build: {
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/firebase') || id.includes('node_modules/@firebase')) {
              return 'firebase'
            }
            if (id.includes('node_modules/@tiptap') || id.includes('node_modules/prosemirror')) {
              return 'editor'
            }
            if (id.includes('node_modules/recharts') || id.includes('node_modules/d3-')) {
              return 'charts'
            }
            return undefined
          },
        },
      },
    },
  }
})
