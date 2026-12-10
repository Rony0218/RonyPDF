// Texto de una página con la caja de cada carácter.  Port de _datos_texto, _ajustar y
// _zonas_de_tramo de ronypdf/censura.py: arma el texto de la página como una sola cadena
// (con espacios y saltos agregados donde hace falta) y sabe qué caja ocupa cada carácter,
// para convertir una coincidencia [inicio, fin) del texto en rectángulos sobre la página.
import type * as mupdf from 'mupdf';

export type Rect = [number, number, number, number];

export interface PaginaTexto {
  texto: string;
  /** posición en el texto → índice de caja (-1 = espacio o salto agregado) */
  mapa: number[];
  cajas: Rect[];
  base: number[];
  tam: number[];
  renglon: number[];
  renglones: Rect[];
  horizontal: boolean[];
  /** índice de caja → posición en el texto */
  pos: number[];
}

export interface Zona {
  rect: Rect;
  desde: number;
  hasta: number;
}

const esEspacio = (c: string) => /\s/u.test(c);

function cajaDeQuad(q: number[]): Rect {
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function textoDePagina(page: mupdf.Page): PaginaTexto {
  const st = page.toStructuredText('preserve-whitespace');
  const pag = textoDeStext(st);
  st.destroy();
  return pag;
}

export function textoDeStext(st: mupdf.StructuredText): PaginaTexto {
  const texto: string[] = [];
  const pag: PaginaTexto = {
    texto: '', mapa: [], cajas: [], base: [], tam: [], renglon: [], renglones: [], horizontal: [], pos: [],
  };
  let dx = 1;
  let dy = 0;
  let prev = -1;
  let lid = -1;
  const ultimo = () => texto[texto.length - 1];
  st.walk({
    beginLine(bbox, _wmode, dir) {
      lid = pag.renglones.length;
      pag.renglones.push([bbox[0], bbox[1], bbox[2], bbox[3]]);
      dx = dir[0];
      dy = dir[1];
      pag.horizontal.push(Math.abs(dy) < 0.1);
      prev = -1;
    },
    onChar(c, origin, _font, size, quad) {
      size = size || 10;
      if (!c || esEspacio(c)) {
        if (texto.length && ultimo() !== ' ' && ultimo() !== '\n') {
          texto.push(' ');
          pag.mapa.push(-1);
        }
        return;
      }
      const b = cajaDeQuad(quad as unknown as number[]);
      if (prev >= 0 && texto.length && ultimo() !== ' ') {
        const pb = pag.cajas[prev];
        let gap: number;
        if (dx >= 0.7) gap = b[0] - pb[2];
        else if (dx <= -0.7) gap = pb[0] - b[2];
        else if (dy >= 0.7) gap = b[1] - pb[3];
        else gap = pb[1] - b[3];
        if (gap > 0.25 * size) {
          texto.push(' ');
          pag.mapa.push(-1);
        }
      }
      const k = pag.cajas.length;
      pag.cajas.push(b);
      pag.base.push(origin[1]);
      pag.tam.push(size);
      pag.renglon.push(lid);
      // Un carácter de JavaScript es una unidad UTF-16: los que ocupan dos (emoji, símbolos raros)
      // se guardan completos y las dos posiciones apuntan a la misma caja.
      for (const u of c.split('')) {
        if (pag.pos.length === k) pag.pos.push(texto.length);
        texto.push(u);
        pag.mapa.push(k);
      }
      prev = k;
    },
    endLine() {
      if (texto.length && ultimo() === ' ') {
        texto[texto.length - 1] = '\n';
      } else if (texto.length && ultimo() !== '\n') {
        texto.push('\n');
        pag.mapa.push(-1);
      }
    },
  });
  pag.texto = texto.join('');
  return pag;
}

const cruza = (a: Rect, b: Rect, tol = 0) =>
  a[0] < b[2] + tol && b[0] < a[2] + tol && a[1] < b[3] && b[1] < a[3];

function union(cajas: Rect[]): Rect {
  let [x0, y0, x1, y1] = cajas[0];
  for (const b of cajas) {
    x0 = Math.min(x0, b[0]);
    y0 = Math.min(y0, b[1]);
    x1 = Math.max(x1, b[2]);
    y1 = Math.max(y1, b[3]);
  }
  return [x0, y0, x1, y1];
}

/** Caja estrecha de un carácter (de la parte alta de las mayúsculas a la de los descendentes). */
function ajustada(pag: PaginaTexto, k: number): Rect {
  const b = pag.cajas[k];
  const y = pag.base[k];
  const s = pag.tam[k];
  return [b[0], Math.max(b[1], y - 0.8 * s), b[2], Math.min(b[3], y + 0.22 * s)];
}

const porRenglonCache = new WeakMap<PaginaTexto, Map<number, number[]>>();

function cajasDeRenglon(pag: PaginaTexto, lid: number): number[] {
  let cache = porRenglonCache.get(pag);
  if (!cache) {
    cache = new Map();
    pag.renglon.forEach((ren, k) => {
      const l = cache!.get(ren);
      if (l) l.push(k);
      else cache!.set(ren, [k]);
    });
    porRenglonCache.set(pag, cache);
  }
  return cache.get(lid) ?? [];
}

/**
 * Recorta `rect` para no tocar caracteres vecinos (renglones de arriba y abajo y palabras del lado).
 * MuPDF borra todo carácter cuya caja toca la zona de censura; las cajas de letra suelen ser más
 * altas que el interlineado, así que sin este ajuste se irían también los renglones vecinos.
 */
function ajustar(pag: PaginaTexto, objetivo: Set<number>, rect: Rect, estrecha = false): Rect {
  const r: Rect = [...rect];
  const cx = (r[0] + r[2]) / 2;
  const cy = (r[1] + r[3]) / 2;
  const propios = new Set([...objetivo].map((k) => pag.renglon[k]));
  pag.renglones.forEach((lb, lid) => {
    if (!cruza(lb, r, 0.5)) return;
    for (const k of cajasDeRenglon(pag, lid)) {
      if (objetivo.has(k)) continue;
      const b = estrecha ? ajustada(pag, k) : pag.cajas[k];
      if (!cruza(b, r, 0.3)) continue;
      const mismo =
        propios.has(lid) ||
        Math.min(b[3], r[3]) - Math.max(b[1], r[1]) > 0.6 * Math.min(b[3] - b[1], r[3] - r[1]);
      if (mismo) {
        if ((b[0] + b[2]) / 2 < cx) r[0] = Math.max(r[0], b[2] + 0.3);
        else r[2] = Math.min(r[2], b[0] - 0.3);
      } else if ((b[1] + b[3]) / 2 < cy) {
        r[1] = Math.max(r[1], b[3] + 0.2);
      } else {
        r[3] = Math.min(r[3], b[1] - 0.2);
      }
    }
  });
  return r;
}

/** Divide la coincidencia [s, e) en renglones y devuelve la zona de cada uno. */
export function zonasDeTramo(pag: PaginaTexto, s: number, e: number): Zona[] {
  const grupos = new Map<number, number[]>();
  for (let i = s; i < e; i++) {
    const k = pag.mapa[i];
    if (k < 0) continue;
    const lid = pag.renglon[k];
    const g = grupos.get(lid);
    if (!g) grupos.set(lid, [k]);
    else if (g[g.length - 1] !== k) g.push(k);
  }
  const orden = [...grupos.keys()].sort((a, b) => pag.pos[grupos.get(a)![0]] - pag.pos[grupos.get(b)![0]]);
  const out: Zona[] = [];
  for (const lid of orden) {
    const ks = grupos.get(lid)!;
    const desde = pag.pos[ks[0]];
    let hasta = pag.pos[ks[ks.length - 1]] + 1;
    while (hasta < pag.mapa.length && pag.mapa[hasta] === ks[ks.length - 1]) hasta++;
    const completa = union(ks.map((k) => pag.cajas[k]));
    const objetivo = new Set(ks);
    let r: Rect;
    if (pag.horizontal[lid]) {
      r = ajustar(pag, objetivo, completa);
      const alto = Math.min(...ks.map((k) => pag.tam[k]));
      if (r[3] - r[1] < 0.25 * alto || r[2] <= r[0]) {
        r = ajustar(pag, objetivo, union(ks.map((k) => ajustada(pag, k))), true);
      }
      if (r[3] - r[1] <= 0.3 || r[2] <= r[0]) r = union(ks.map((k) => ajustada(pag, k)));
    } else {
      r = completa;
    }
    out.push({ rect: r, desde, hasta });
  }
  return out;
}

export function contexto(texto: string, desde: number, hasta: number, ancho = 30): string {
  const antes = texto.slice(Math.max(0, desde - ancho), desde).replace(/\n/g, ' ');
  const despues = texto.slice(hasta, hasta + ancho).replace(/\n/g, ' ');
  return (
    (desde > ancho ? '…' : '') +
    antes +
    texto.slice(desde, hasta).replace(/\n/g, ' ') +
    despues +
    (hasta + ancho < texto.length ? '…' : '')
  );
}

/**
 * Quita solapes entre coincidencias: gana la que empieza antes y, entre las que empiezan igual,
 * la más larga (y luego la de menor prioridad).  Recorta espacios de los bordes.
 */
export function sinSolapes<T extends { inicio: number; fin: number; prioridad: number }>(
  texto: string,
  cand: T[],
): T[] {
  const orden = [...cand].sort(
    (a, b) => a.inicio - b.inicio || b.fin - b.inicio - (a.fin - a.inicio) || a.prioridad - b.prioridad,
  );
  const out: T[] = [];
  let fin = -1;
  for (const c of orden) {
    if (c.fin <= fin) continue;
    let s = c.inicio;
    let e = c.fin;
    while (s < e && esEspacio(texto[s])) s++;
    while (e > s && esEspacio(texto[e - 1])) e--;
    if (e > s) {
      out.push({ ...c, inicio: s, fin: e });
      fin = Math.max(fin, e);
    }
  }
  return out;
}
