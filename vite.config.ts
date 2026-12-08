import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const providers = fileURLToPath(new URL('./src/providers/', import.meta.url));
const index = fileURLToPath(new URL('./public/data/books.json', import.meta.url));

/**
 * Saved search results depend on the search code and the bundled index, so
 * they are saved under a fingerprint of both: providers/util.ts gets it in
 * place of "__RULES_ID__" (recomputed whenever one of them changes, also in
 * dev), and results saved under another fingerprint are dropped.
 */
function rulesId(): Plugin {
  const hash = () => {
    const h = createHash('sha1');
    for (const f of readdirSync(providers).sort()) h.update(readFileSync(providers + f));
    try {
      h.update(readFileSync(index));
    } catch {
      /* no index yet */
    }
    return h.digest('hex').slice(0, 10);
  };
  return {
    name: 'rules-id',
    transform(code, id) {
      if (id.startsWith(providers) && id.endsWith('util.ts')) return code.replace('__RULES_ID__', hash());
    },
    handleHotUpdate({ file, server }) {
      if (!file.startsWith(providers) && file !== index) return;
      for (const m of server.moduleGraph.getModulesByFile(providers + 'util.ts') ?? []) server.moduleGraph.invalidateModule(m);
    },
  };
}

// A static site: `npm run build` writes dist/, which any static host can serve.
// base './' keeps asset paths relative, so it also works from a subfolder (GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [react(), rulesId()],
  server: { port: 5173 },
});
