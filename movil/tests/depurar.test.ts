import { it } from 'vitest';
import { detectarConDetalle } from '../src/escaner/procesar';
import { ESCENAS } from './escenas';

// Solo corre con ESCENA=<parte del nombre> (o ESCENA=* para todas): imprime los mejores candidatos.
const cual = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.ESCENA;
it.skipIf(!cual)('depurar', () => {
  for (const e of ESCENAS.filter((x) => cual === '*' || x.nombre.includes(cual!))) {
    const { img, verdad } = e.armar();
    const d = detectarConDetalle(img);
    const v = verdad.map((p) => `${(p.x / d.fx).toFixed(0)},${(p.y / d.fy).toFixed(0)}`).join(' ');
    console.log(`\n== ${e.nombre}  verdad: ${v}`);
    const mejorP = Math.max(...d.candidatos.map((c) => c.puntaje));
    const top = d.candidatos.filter((c) => c.puntaje >= mejorP - 0.08).sort((a, b) => b.area - a.area).slice(0, 6);
    console.log(`elegido: ${d.esquinas?.map((p) => `${(p.x / d.fx).toFixed(0)},${(p.y / d.fy).toFixed(0)}`).join(' ')}`);
    const vt = verdad.map((p) => ({ x: p.x / d.fx, y: p.y / d.fy }));
    const err = (q: { x: number; y: number }[]) => Math.max(...q.map((p, i) => Math.hypot(p.x - vt[i].x, p.y - vt[i].y)));
    const cerca = [...d.candidatos].sort((a, b) => err(a.q) - err(b.q))[0];
    if (cerca) console.log(`más cerca de la verdad (${err(cerca.q).toFixed(1)} px): ${cerca.origen} p=${cerca.puntaje.toFixed(2)} a=${cerca.area.toFixed(2)} ${cerca.q.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}`);
    console.log(`candidatos: ${d.candidatos.length}`);
    // rectas verdaderas de cada lado (normal en grados y rho) para comparar con las de Hough
    const ver = vt.map((a, k) => {
      const b = vt[(k + 1) % 4];
      let th = Math.atan2(b.x - a.x, -(b.y - a.y));
      if (th < 0) th += Math.PI;
      if (th >= Math.PI) th -= Math.PI;
      return `${Math.round((th * 180) / Math.PI)}°/${Math.round(a.x * Math.cos(th) + a.y * Math.sin(th))}`;
    });
    console.log(`lados verdaderos: ${ver.join('  ')}`);
    console.log(`rectas: ${d.rectas.map((r) => `${r.grados}°/${r.rho}(${r.votos})`).join(' ')}`);
    for (const c of top) console.log(`${c.origen.padEnd(8)} p=${c.puntaje.toFixed(2)} a=${c.area.toFixed(2)} m=${c.marco}  ${c.q.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}`);
  }
});
