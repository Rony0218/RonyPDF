import { describe, expect, it } from 'vitest';
import {
  aplicarFiltro,
  detectarEsquinas,
  enderezar,
  esquinasPorDefecto,
  rotar,
  tamanoEnderezado,
  type Imagen,
  type Punto,
} from '../src/escaner/procesar';

// ───────────────────────── utilidades para armar imágenes sintéticas ─────────────────────────

type RGB = [number, number, number];

/** Generador pseudoaleatorio con semilla (mulberry32): las pruebas dan siempre lo mismo. */
function azar(semilla: number): () => number {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function imagenLisa(w: number, h: number, c: RGB): Imagen {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = c[0];
    data[i + 1] = c[1];
    data[i + 2] = c[2];
    data[i + 3] = 255;
  }
  return { width: w, height: h, data };
}

/** Pinta cada píxel con `f`; `c` trae el color actual y se reutiliza para no crear un arreglo por píxel. */
function pintar(img: Imagen, f: (x: number, y: number, c: RGB) => void): void {
  const c: RGB = [0, 0, 0];
  const d = img.data;
  for (let y = 0, i = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++, i += 4) {
      c[0] = d[i];
      c[1] = d[i + 1];
      c[2] = d[i + 2];
      f(x, y, c);
      d[i] = c[0];
      d[i + 1] = c[1];
      d[i + 2] = c[2];
      d[i + 3] = 255;
    }
  }
}

/**
 * Homografía del cuadrado unidad al cuadrilátero resolviendo el sistema 8×8 a mano (independiente
 * de la implementación del módulo, para que la prueba la verifique de verdad). Matriz 3×3 por filas.
 */
function homografia(q: Punto[]): number[] {
  const unidad = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = unidad[i];
    const { x, y } = q[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x]);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y, y]);
  }
  for (let col = 0; col < 8; col++) {
    let piv = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = A[r][col] / A[col][col];
      for (let k = col; k < 9; k++) A[r][k] -= f * A[col][k];
    }
  }
  return [...A.map((fila, i) => fila[8] / fila[i]), 1];
}

function invertir(m: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
}

/** Pinta el contenido de una página (coordenadas u, v ∈ [0, 1)) dentro del cuadrilátero, con perspectiva. */
function pintarPagina(img: Imagen, q: Punto[], f: (u: number, v: number, c: RGB) => void): void {
  const inv = invertir(homografia(q));
  const x0 = Math.max(0, Math.floor(Math.min(...q.map((p) => p.x))));
  const x1 = Math.min(img.width - 1, Math.ceil(Math.max(...q.map((p) => p.x))));
  const y0 = Math.max(0, Math.floor(Math.min(...q.map((p) => p.y))));
  const y1 = Math.min(img.height - 1, Math.ceil(Math.max(...q.map((p) => p.y))));
  const c: RGB = [0, 0, 0];
  const d = img.data;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const z = inv[6] * px + inv[7] * py + inv[8];
      const u = (inv[0] * px + inv[1] * py + inv[2]) / z;
      const v = (inv[3] * px + inv[4] * py + inv[5]) / z;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
      const i = (y * img.width + x) * 4;
      c[0] = d[i];
      c[1] = d[i + 1];
      c[2] = d[i + 2];
      f(u, v, c);
      d[i] = c[0];
      d[i + 1] = c[1];
      d[i + 2] = c[2];
    }
  }
}

/** Rectángulo centrado, con el borde de arriba más angosto (perspectiva) y girado en sentido horario. */
function cuadrilatero(cx: number, cy: number, ancho: number, alto: number, grados: number, estrechar: number): Punto[] {
  const a = ancho / 2;
  const b = alto / 2;
  const base = [
    { x: -a * (1 - estrechar), y: -b },
    { x: a * (1 - estrechar), y: -b },
    { x: a, y: b },
    { x: -a, y: b },
  ];
  const t = (grados * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  return base.map((p) => ({ x: cx + p.x * cos - p.y * sin, y: cy + p.x * sin + p.y * cos }));
}

/** Mesa oscura con veta, degradado y ruido. */
function mesa(img: Imagen, base: RGB, semilla: number, ruido = 14): void {
  const r = azar(semilla);
  pintar(img, (x, y, c) => {
    const veta = 8 * Math.sin(x * 0.02 + Math.sin(y * 0.005) * 3);
    const degradado = 1 - 0.25 * (y / img.height);
    const n = (r() - 0.5) * ruido;
    c[0] = (base[0] + veta) * degradado + n;
    c[1] = (base[1] + veta * 0.7) * degradado + n;
    c[2] = (base[2] + veta * 0.5) * degradado + n;
  });
}

interface OpcionesHoja {
  papel?: RGB;
  /** Fracción de luz que se pierde de izquierda a derecha de la hoja. */
  sombra?: number;
  /** Renglones que llegan hasta el borde derecho de la hoja. */
  textoAlBorde?: boolean;
  /** Separación de los renglones (en fracción del alto de la hoja). */
  interlineado?: number;
}

/** Hoja con renglones de "texto" oscuro y un bloque de foto. */
function hoja(opc: OpcionesHoja = {}): (u: number, v: number, c: RGB) => void {
  const papel = opc.papel ?? [238, 235, 228];
  const sombra = opc.sombra ?? 0;
  const paso = opc.interlineado ?? 0.035;
  const fin = opc.textoAlBorde ? 1.01 : 0.92;
  return (u, v, c) => {
    const luz = 1 - sombra * u;
    let color: RGB = papel;
    const enRenglon = v > 0.08 && v < 0.92 && ((v - 0.08) / paso) % 1 < 0.34;
    if (enRenglon && u > 0.08 && u < fin) color = [30, 30, 36];
    if (u > 0.55 && u < 0.88 && v > 0.1 && v < 0.3) color = [70, 80, 100];
    c[0] = color[0] * luz;
    c[1] = color[1] * luz;
    c[2] = color[2] * luz;
  };
}

function erroresEsquinas(det: Punto[] | null, verdad: Punto[]): number[] {
  expect(det).not.toBeNull();
  return det!.map((p, i) => Math.hypot(p.x - verdad[i].x, p.y - verdad[i].y));
}

const fmt = (v: number) => v.toFixed(2);

// ───────────────────────── detección de esquinas ─────────────────────────

describe('detectarEsquinas', () => {
  it('encuentra una hoja girada y en perspectiva con texto, en orden y con error < 2 % de la diagonal', () => {
    const w = 1200;
    const h = 1600;
    const img = imagenLisa(w, h, [0, 0, 0]);
    mesa(img, [70, 52, 40], 1);
    const verdad = cuadrilatero(610, 790, 820, 1150, 15, 0.1);
    pintarPagina(img, verdad, hoja());

    const det = detectarEsquinas(img);
    const err = erroresEsquinas(det, verdad);
    const diag = Math.hypot(w, h);
    console.log(`[escaner] hoja 15° + perspectiva: error máx ${fmt((100 * Math.max(...err)) / diag)} % de la diagonal`);
    for (const e of err) expect(e).toBeLessThan(0.02 * diag);
  });

  const casosDificiles: {
    nombre: string;
    w: number;
    h: number;
    verdad: Punto[];
    pagina: (u: number, v: number, c: RGB) => void;
    fondo: RGB;
    /** Algo más en la mesa, pintado antes de la hoja. */
    objetos?: (img: Imagen) => void;
  }[] = [
    {
      nombre: 'hoja girada 28°, con sombra y renglones que tocan el borde',
      w: 1200,
      h: 1600,
      verdad: cuadrilatero(600, 800, 760, 1050, 28, 0.06),
      pagina: hoja({ sombra: 0.35, textoAlBorde: true }),
      fondo: [60, 62, 70],
    },
    {
      nombre: 'hoja girada −22° con perspectiva fuerte',
      w: 1200,
      h: 1600,
      verdad: cuadrilatero(600, 820, 840, 1160, -22, 0.2),
      pagina: hoja(),
      fondo: [90, 70, 50],
    },
    {
      nombre: 'cédula con esquinas redondeadas, ~22 % del cuadro',
      w: 1600,
      h: 1200,
      verdad: cuadrilatero(780, 620, 860, 543, -8, 0.05),
      pagina: (u, v, c) => {
        // Esquinas redondeadas: radio del 5 % del ancho, medido en "píxeles de tarjeta".
        const cw = 860;
        const ch = 543;
        const rr = 0.05 * cw;
        const px = u * cw;
        const py = v * ch;
        const dx = px < rr ? rr - px : px > cw - rr ? px - (cw - rr) : 0;
        const dy = py < rr ? rr - py : py > ch - rr ? py - (ch - rr) : 0;
        if (dx * dx + dy * dy > rr * rr) return; // fuera de la tarjeta: queda la mesa
        let color: RGB = [205, 218, 236];
        if (u > 0.06 && u < 0.32 && v > 0.2 && v < 0.85) color = [120, 100, 90]; // foto
        if (u > 0.4 && u < 0.92 && ((v - 0.25) / 0.12) % 1 < 0.3 && v > 0.25 && v < 0.85) color = [40, 45, 70]; // datos
        c[0] = color[0];
        c[1] = color[1];
        c[2] = color[2];
      },
      fondo: [55, 45, 40],
    },
    {
      nombre: 'recibo largo (1:3.5) un poco girado',
      w: 1200,
      h: 1600,
      verdad: cuadrilatero(600, 800, 390, 1365, 6, 0.04),
      pagina: hoja({ papel: [246, 246, 240], interlineado: 0.012 }),
      fondo: [75, 60, 48],
    },
    {
      // La parte alta de la mesa queda tan clara como el papel y se une con la hoja; el celular
      // negro hace que el primer umbral separe "negro" de "todo lo demás".
      nombre: 'mesa clara con luz desigual y un celular negro al lado',
      w: 1200,
      h: 1600,
      verdad: cuadrilatero(560, 720, 760, 1050, 8, 0.06),
      pagina: hoja(),
      fondo: [185, 180, 175],
      objetos: (img) =>
        pintar(img, (x, y, c) => {
          if (x > 900 && x < 1150 && y > 1250 && y < 1580) c[0] = c[1] = c[2] = 15;
        }),
    },
  ];

  for (const caso of casosDificiles) {
    it(`caso difícil: ${caso.nombre}`, () => {
      const img = imagenLisa(caso.w, caso.h, [0, 0, 0]);
      mesa(img, caso.fondo, 7);
      caso.objetos?.(img);
      pintarPagina(img, caso.verdad, caso.pagina);
      const err = erroresEsquinas(detectarEsquinas(img), caso.verdad);
      const diag = Math.hypot(caso.w, caso.h);
      console.log(`[escaner] ${caso.nombre}: error máx ${fmt((100 * Math.max(...err)) / diag)} % de la diagonal`);
      for (const e of err) expect(e).toBeLessThan(0.02 * diag);
    });
  }

  it('devuelve null en una imagen pareja', () => {
    expect(detectarEsquinas(imagenLisa(800, 600, [128, 128, 128]))).toBeNull();
    expect(detectarEsquinas(imagenLisa(800, 600, [250, 250, 250]))).toBeNull();
    expect(detectarEsquinas(imagenLisa(800, 600, [5, 5, 5]))).toBeNull();
  });

  it('devuelve null en una imagen de puro ruido', () => {
    const r = azar(42);
    const img = imagenLisa(800, 600, [0, 0, 0]);
    pintar(img, (_x, _y, c) => {
      c[0] = r() * 256;
      c[1] = r() * 256;
      c[2] = r() * 256;
    });
    expect(detectarEsquinas(img)).toBeNull();
  });

  it('devuelve null si lo claro es media foto pegada a los bordes y no un documento', () => {
    const img = imagenLisa(1200, 1600, [0, 0, 0]);
    pintar(img, (x, _y, c) => {
      c[0] = c[1] = c[2] = x < 660 ? 50 : 220;
    });
    expect(detectarEsquinas(img)).toBeNull();
  });

  it('devuelve null si el documento ocupa menos del ~15 % del cuadro', () => {
    const img = imagenLisa(1200, 1600, [0, 0, 0]);
    mesa(img, [70, 52, 40], 3);
    pintarPagina(img, cuadrilatero(600, 800, 330, 460, 10, 0), hoja()); // ≈ 8 % del cuadro
    expect(detectarEsquinas(img)).toBeNull();
  });

  it('tarda poco en una foto de 4000×3000 (12 MP)', () => {
    const w = 4000;
    const h = 3000;
    const img = imagenLisa(w, h, [0, 0, 0]);
    const d = img.data;
    for (let y = 0, i = 0; y < h; y++) {
      const g = 75 - 20 * (y / h);
      for (let x = 0; x < w; x++, i += 4) {
        d[i] = g + ((x * 7 + y * 13) % 11);
        d[i + 1] = g * 0.8;
        d[i + 2] = g * 0.65;
      }
    }
    const verdad = cuadrilatero(2000, 1520, 2000, 2700, -12, 0.08);
    pintarPagina(img, verdad, hoja());

    const t0 = performance.now();
    const det = detectarEsquinas(img);
    const frio = performance.now() - t0;
    const t1 = performance.now();
    detectarEsquinas(img);
    const caliente = performance.now() - t1;
    console.log(`[escaner] detección 4000×3000: ${frio.toFixed(1)} ms la primera vez, ${caliente.toFixed(1)} ms la segunda`);

    const err = erroresEsquinas(det, verdad);
    for (const e of err) expect(e).toBeLessThan(0.02 * Math.hypot(w, h));
    // La meta es < 300 ms; el margen amplio evita fallos falsos en un CI lento.
    expect(Math.min(frio, caliente)).toBeLessThan(1500);
  });
});

describe('esquinasPorDefecto', () => {
  it('es el cuadro completo con un margen pequeño, en orden', () => {
    const q = esquinasPorDefecto(1000, 800);
    expect(q).toEqual([
      { x: 40, y: 40 },
      { x: 960, y: 40 },
      { x: 960, y: 760 },
      { x: 40, y: 760 },
    ]);
  });
});

// ───────────────────────── enderezado ─────────────────────────

describe('tamanoEnderezado', () => {
  it('promedia los lados opuestos y no agranda', () => {
    const rect = [
      { x: 10, y: 20 },
      { x: 310, y: 20 },
      { x: 310, y: 620 },
      { x: 10, y: 620 },
    ];
    expect(tamanoEnderezado(rect, 2000)).toEqual({ ancho: 300, alto: 600 });
    expect(tamanoEnderezado(rect, 400)).toEqual({ ancho: 200, alto: 400 });
  });

  it('respeta maxLado y conserva la proporción en un trapecio', () => {
    const trapecio = [
      { x: 100, y: 0 },
      { x: 300, y: 0 },
      { x: 400, y: 500 },
      { x: 0, y: 500 },
    ];
    const lado = Math.hypot(100, 500);
    const sinLimite = tamanoEnderezado(trapecio, 5000);
    expect(sinLimite).toEqual({ ancho: 300, alto: Math.round(lado) });
    const limitado = tamanoEnderezado(trapecio, 255);
    expect(Math.max(limitado.ancho, limitado.alto)).toBeLessThanOrEqual(255);
    expect(limitado.alto).toBe(255);
    expect(limitado.ancho / limitado.alto).toBeCloseTo(300 / lado, 2);
  });
});

describe('enderezar', () => {
  it('convierte un tablero en perspectiva en un tablero recto', () => {
    const img = imagenLisa(500, 400, [128, 128, 128]);
    const q = [
      { x: 60, y: 50 },
      { x: 430, y: 82 },
      { x: 462, y: 352 },
      { x: 38, y: 330 },
    ];
    pintarPagina(img, q, (u, v, c) => {
      const negro = (Math.floor(u * 8) + Math.floor(v * 6)) % 2 === 1;
      c[0] = c[1] = c[2] = negro ? 20 : 235;
    });

    const out = enderezar(img, q, 320, 240);
    expect(out.width).toBe(320);
    expect(out.height).toBe(240);
    for (let j = 0; j < 6; j++) {
      for (let i = 0; i < 8; i++) {
        const o = ((40 * j + 20) * 320 + (40 * i + 20)) * 4;
        const negro = (i + j) % 2 === 1;
        if (negro) expect(out.data[o]).toBeLessThan(60);
        else expect(out.data[o]).toBeGreaterThan(195);
      }
    }
    for (let i = 3; i < out.data.length; i += 4) {
      if (out.data[i] !== 255) throw new Error(`alfa ${out.data[i]} en el píxel ${(i - 3) / 4}`);
    }
  });

  it('con las esquinas del cuadro completo reproduce la imagen', () => {
    const img = imagenLisa(40, 30, [0, 0, 0]);
    pintar(img, (x, y, c) => {
      c[0] = x * 6;
      c[1] = y * 8;
      c[2] = 99;
    });
    const cuadro = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 30 },
      { x: 0, y: 30 },
    ];
    const out = enderezar(img, cuadro, 40, 30);
    expect(Array.from(out.data)).toEqual(Array.from(img.data));
  });
});

// ───────────────────────── filtros ─────────────────────────

describe('aplicarFiltro', () => {
  it("'original' devuelve una copia", () => {
    const img = imagenLisa(10, 10, [1, 2, 3]);
    const out = aplicarFiltro(img, 'original');
    expect(out.data).not.toBe(img.data);
    expect(Array.from(out.data)).toEqual(Array.from(img.data));
  });

  it("'bn' deja solo 0/255: el trazo sigue negro y el papel queda blanco a lo largo de una sombra", () => {
    const w = 600;
    const h = 400;
    const img = imagenLisa(w, h, [0, 0, 0]);
    const esTrazo = (x: number, y: number) =>
      (y >= 80 && y < 320 && (x - 40) % 90 >= 0 && (x - 40) % 90 < 4 && x < 560) || (y >= 200 && y < 204 && x >= 20 && x < 580);
    pintar(img, (x, y, c) => {
      const papel = 240 - (150 * x) / (w - 1); // de 240 a 90: sombra fuerte hacia la derecha
      const v = esTrazo(x, y) ? papel * 0.3 : papel;
      c[0] = c[1] = c[2] = v;
    });

    const out = aplicarFiltro(img, 'bn');
    let trazoNoNegro = 0;
    let papelNoBlanco = 0;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        const v = out.data[i];
        if (v !== 0 && v !== 255) throw new Error(`valor ${v} en (${x}, ${y})`);
        if (out.data[i + 1] !== v || out.data[i + 2] !== v || out.data[i + 3] !== 255) throw new Error(`píxel no gris en (${x}, ${y})`);
        if (esTrazo(x, y)) {
          if (v !== 0) trazoNoNegro++;
        } else if (v !== 255) papelNoBlanco++;
      }
    }
    expect(trazoNoNegro).toBe(0);
    expect(papelNoBlanco).toBe(0);
  });

  /** Página con sombra en una esquina, renglones de texto y un sello rojo. */
  function paginaSombreada(): { img: Imagen; tipo: (x: number, y: number) => 'papel' | 'texto' | 'sello' } {
    const w = 600;
    const h = 800;
    const img = imagenLisa(w, h, [0, 0, 0]);
    const tipo = (x: number, y: number) => {
      if (x >= 380 && x < 520 && y >= 60 && y < 160) return 'sello';
      if (y >= 200 && y < 760 && (y - 200) % 28 < 9 && x >= 50 && x < 550) return 'texto';
      return 'papel';
    };
    pintar(img, (x, y, c) => {
      const luz = 1 - 0.5 * (x / w) * (y / h);
      const t = tipo(x, y);
      const color: RGB = t === 'sello' ? [200, 40, 40] : t === 'texto' ? [35, 35, 40] : [240, 236, 228];
      c[0] = color[0] * luz;
      c[1] = color[1] * luz;
      c[2] = color[2] * luz;
    });
    return { img, tipo };
  }

  function medias(img: Imagen, tipo: (x: number, y: number) => string, cual: string, soloSombra = false): RGB {
    const s: RGB = [0, 0, 0];
    let n = 0;
    for (let y = 0, i = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++, i += 4) {
        if (tipo(x, y) !== cual) continue;
        if (soloSombra && (x < img.width / 2 || y < img.height / 2)) continue;
        s[0] += img.data[i];
        s[1] += img.data[i + 1];
        s[2] += img.data[i + 2];
        n++;
      }
    }
    return s.map((v) => v / n) as RGB;
  }
  const gris = (c: RGB) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];

  it("'documento' aclara el papel sombreado, oscurece el texto y conserva el color", () => {
    const { img, tipo } = paginaSombreada();
    const out = aplicarFiltro(img, 'documento');
    const papelAntes = gris(medias(img, tipo, 'papel'));
    const papelDespues = gris(medias(out, tipo, 'papel'));
    const sombraAntes = gris(medias(img, tipo, 'papel', true));
    const sombraDespues = gris(medias(out, tipo, 'papel', true));
    const textoAntes = gris(medias(img, tipo, 'texto'));
    const textoDespues = gris(medias(out, tipo, 'texto'));
    const sello = medias(out, tipo, 'sello');
    console.log(
      `[escaner] documento: papel ${fmt(papelAntes)} → ${fmt(papelDespues)}, papel en sombra ${fmt(sombraAntes)} → ${fmt(sombraDespues)}, texto ${fmt(textoAntes)} → ${fmt(textoDespues)}, sello ${sello.map(Math.round).join(',')}`,
    );
    expect(papelDespues).toBeGreaterThan(papelAntes + 15);
    expect(papelDespues).toBeGreaterThan(245);
    expect(sombraDespues).toBeGreaterThan(240);
    expect(textoDespues).toBeLessThan(textoAntes);
    expect(sello[0] - sello[1]).toBeGreaterThan(100); // el sello sigue rojo
    for (let i = 3; i < out.data.length; i += 4) if (out.data[i] !== 255) throw new Error('salida no opaca');
  });

  it("'gris' hace lo mismo pero en escala de grises", () => {
    const { img, tipo } = paginaSombreada();
    const out = aplicarFiltro(img, 'gris');
    for (let i = 0; i < out.data.length; i += 4) {
      if (out.data[i] !== out.data[i + 1] || out.data[i] !== out.data[i + 2]) throw new Error(`píxel con color en ${i / 4}`);
    }
    expect(gris(medias(out, tipo, 'papel'))).toBeGreaterThan(gris(medias(img, tipo, 'papel')) + 15);
    expect(gris(medias(out, tipo, 'papel', true))).toBeGreaterThan(240);
    expect(gris(medias(out, tipo, 'texto'))).toBeLessThan(gris(medias(img, tipo, 'texto')));
  });
});

// ───────────────────────── rotación ─────────────────────────

describe('rotar', () => {
  /** Imagen 3×2 donde cada píxel guarda sus coordenadas: R = x, G = y. */
  function marcada(): Imagen {
    const img = imagenLisa(3, 2, [0, 0, 7]);
    pintar(img, (x, y, c) => {
      c[0] = x;
      c[1] = y;
    });
    return img;
  }
  const leer = (img: Imagen, x: number, y: number) => {
    const i = (y * img.width + x) * 4;
    return [img.data[i], img.data[i + 1]];
  };

  it('90° intercambia las dimensiones y lleva (x, y) a (alto − 1 − y, x)', () => {
    const img = marcada();
    const out = rotar(img, 90);
    expect([out.width, out.height]).toEqual([2, 3]);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) expect(leer(out, 2 - 1 - y, x)).toEqual([x, y]);
  });

  it('180° y 270° también ubican bien cada píxel', () => {
    const img = marcada();
    const r180 = rotar(img, 180);
    const r270 = rotar(img, 270);
    expect([r180.width, r180.height]).toEqual([3, 2]);
    expect([r270.width, r270.height]).toEqual([2, 3]);
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 3; x++) {
        expect(leer(r180, 3 - 1 - x, 2 - 1 - y)).toEqual([x, y]);
        expect(leer(r270, y, 3 - 1 - x)).toEqual([x, y]);
      }
    }
  });

  it('cuatro giros de 90° devuelven la imagen original y 0° la copia', () => {
    const img = marcada();
    let r = rotar(img, 0);
    expect(r.data).not.toBe(img.data);
    for (let k = 0; k < 4; k++) r = rotar(r, 90);
    expect(Array.from(r.data)).toEqual(Array.from(img.data));
  });
});
