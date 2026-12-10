import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

function listar(dir: string): string[] {
  return readdirSync(dir).flatMap((n: string) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? listar(p) : [p];
  });
}

/**
 * Escribe dist/sw.js con la lista de todos los archivos construidos (para guardarlos en el celular)
 * y una versión que cambia cuando cambia cualquiera de ellos.
 */
function trabajadorDeServicio(): Plugin {
  let salida = 'dist';
  let raiz = '.';
  return {
    name: 'ronypdf-sw',
    apply: 'build',
    configResolved(c) {
      raiz = c.root;
      salida = resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const archivos = listar(salida)
        .map((p) => relative(salida, p).split('\\').join('/'))
        .filter((f) => f !== 'sw.js' && !f.endsWith('.map'))
        .sort();
      const plantilla = readFileSync(resolve(raiz, 'src/sw.js'), 'utf8');
      const hash = createHash('sha256').update(plantilla);
      for (const f of archivos) hash.update(f).update(readFileSync(join(salida, f)));
      const fuente = plantilla
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__ARCHIVOS__', JSON.stringify(['./', ...archivos.map((f) => `./${f}`)]));
      writeFileSync(join(salida, 'sw.js'), fuente);
    },
  };
}

export default defineConfig({
  base: './',
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 2000 },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['mupdf'] },
  plugins: [trabajadorDeServicio()],
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 30000 },
});
