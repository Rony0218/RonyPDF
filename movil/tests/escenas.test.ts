/** Pasa cada escena del banco (tests/escenas.ts) por el detector y mide el error de las esquinas. */
import { describe, expect, it } from 'vitest';
import { detectarEsquinas } from '../src/escaner/procesar';
import { ESCENAS } from './escenas';

const fmt = (v: number) => v.toFixed(2);

describe('escenas realistas', () => {
  const resultados: { nombre: string; error: number | null; ms: number }[] = [];
  for (const e of ESCENAS) {
    it(`${e.nombre}${e.dificil ? ' (difícil, solo se mide)' : ''}`, () => {
      const { img, verdad } = e.armar();
      const t0 = performance.now();
      const det = detectarEsquinas(img);
      const ms = performance.now() - t0;
      const diag = Math.hypot(img.width, img.height);
      const error = det ? Math.max(...det.map((p, i) => Math.hypot(p.x - verdad[i].x, p.y - verdad[i].y))) / diag : null;
      resultados.push({ nombre: e.nombre, error, ms });
      console.log(`[escenas] ${e.nombre}: ${error === null ? 'NO ENCONTRÓ' : `error ${fmt(100 * error)} %`} · ${ms.toFixed(0)} ms`);
      if (e.dificil) return;
      expect(error).not.toBeNull();
      expect(error!).toBeLessThan(0.02);
    });
  }
  it('resumen', () => {
    const bien = resultados.filter((r) => r.error !== null && r.error < 0.02).length;
    console.log(`[escenas] ${bien} de ${resultados.length} bien`);
  });
});
