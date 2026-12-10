/**
 * Fotos sintéticas para probar el escáner: mesas, hojas en perspectiva, luz, sombras, ruido y
 * desenfoque. Todo es determinista (semillas fijas) para que las pruebas den siempre lo mismo.
 */
import type { Imagen, Punto } from '../src/escaner/procesar';

export type RGB = [number, number, number];

/** Generador pseudoaleatorio con semilla (mulberry32): las pruebas dan siempre lo mismo. */
export function azar(semilla: number): () => number {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function imagenLisa(w: number, h: number, c: RGB): Imagen {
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
export function pintar(img: Imagen, f: (x: number, y: number, c: RGB) => void): void {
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
export function homografia(q: Punto[]): number[] {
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

export function invertir(m: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
}

/** Pinta el contenido de una página (coordenadas u, v ∈ [0, 1)) dentro del cuadrilátero, con perspectiva. */
export function pintarPagina(img: Imagen, q: Punto[], f: (u: number, v: number, c: RGB) => void): void {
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
export function cuadrilatero(cx: number, cy: number, ancho: number, alto: number, grados: number, estrechar: number): Punto[] {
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
export function mesa(img: Imagen, base: RGB, semilla: number, ruido = 14): void {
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

export interface OpcionesHoja {
  papel?: RGB;
  /** Fracción de luz que se pierde de izquierda a derecha de la hoja. */
  sombra?: number;
  /** Renglones que llegan hasta el borde derecho de la hoja. */
  textoAlBorde?: boolean;
  /** Separación de los renglones (en fracción del alto de la hoja). */
  interlineado?: number;
}

/** Hoja con renglones de "texto" oscuro y un bloque de foto. */
export function hoja(opc: OpcionesHoja = {}): (u: number, v: number, c: RGB) => void {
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


// ───────────────────────── escenas realistas ─────────────────────────

/** Superficie con veta de madera (clara u oscura) y un poco de ruido de textura. */
export function madera(img: Imagen, base: RGB, semilla: number): void {
  const r = azar(semilla);
  pintar(img, (x, y, c) => {
    const onda = Math.sin(y * 0.045 + Math.sin(x * 0.004) * 4 + Math.sin(y * 0.0013) * 6);
    const veta = 14 * onda + 6 * Math.sin(y * 0.31 + x * 0.002);
    const n = (r() - 0.5) * 8;
    c[0] = base[0] + veta + n;
    c[1] = base[1] + veta * 0.8 + n;
    c[2] = base[2] + veta * 0.55 + n;
  });
}

/** Superficie lisa con una textura fina (escritorio, sábana, tela). */
export function superficie(img: Imagen, base: RGB, semilla: number, textura = 6): void {
  const r = azar(semilla);
  pintar(img, (_x, _y, c) => {
    const n = (r() - 0.5) * textura;
    c[0] = base[0] + n;
    c[1] = base[1] + n;
    c[2] = base[2] + n;
  });
}

/** Mantel a cuadros de dos colores. */
export function cuadros(img: Imagen, a: RGB, b: RGB, lado: number): void {
  pintar(img, (x, y, c) => {
    const k = (Math.floor(x / lado) + Math.floor(y / lado)) % 2 ? a : b;
    c[0] = k[0];
    c[1] = k[1];
    c[2] = k[2];
  });
}

/** Multiplica cada píxel por la luz que da `f(x, y)` (1 = igual). */
export function luz(img: Imagen, f: (x: number, y: number) => number): void {
  pintar(img, (x, y, c) => {
    const k = f(x, y);
    c[0] *= k;
    c[1] *= k;
    c[2] *= k;
  });
}

/** Sombra suave con forma de elipse (la del celular o la mano sobre la hoja). */
export function sombraElipse(cx: number, cy: number, rx: number, ry: number, fuerza: number): (x: number, y: number) => number {
  return (x, y) => {
    const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
    const t = Math.min(1, Math.max(0, (1.25 - d) / 0.5)); // borde difuso
    return 1 - fuerza * t;
  };
}

/** Reflejo de una lámpara: suma luz alrededor de un punto. */
export function reflejo(img: Imagen, cx: number, cy: number, radio: number, fuerza: number): void {
  pintar(img, (x, y, c) => {
    const d = Math.hypot(x - cx, y - cy) / radio;
    const s = fuerza * Math.exp(-d * d);
    c[0] += s;
    c[1] += s;
    c[2] += s;
  });
}

/** Sombra que la hoja proyecta sobre la mesa: el mismo cuadrilátero corrido y oscurecido. */
export function sombraDeHoja(img: Imagen, q: Punto[], dx: number, dy: number, fuerza: number): void {
  pintarPagina(img, q.map((p) => ({ x: p.x + dx, y: p.y + dy })), (_u, _v, c) => {
    c[0] *= 1 - fuerza;
    c[1] *= 1 - fuerza;
    c[2] *= 1 - fuerza;
  });
}

/** Desenfoque de caja separable en los tres canales (foco suave o movimiento leve). */
export function desenfoque(img: Imagen, r: number): void {
  if (r < 1) return;
  const { width: w, height: h, data: d } = img;
  const tmp = new Float32Array(w * h * 3);
  const v = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    for (let k = 0; k < 3; k++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += d[(y * w + Math.min(w - 1, Math.max(0, i))) * 4 + k];
      for (let x = 0; x < w; x++) {
        tmp[(y * w + x) * 3 + k] = s / v;
        s += d[(y * w + Math.min(w - 1, x + r + 1)) * 4 + k] - d[(y * w + Math.max(0, x - r)) * 4 + k];
      }
    }
  }
  for (let x = 0; x < w; x++) {
    for (let k = 0; k < 3; k++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += tmp[(Math.min(h - 1, Math.max(0, i)) * w + x) * 3 + k];
      for (let y = 0; y < h; y++) {
        d[(y * w + x) * 4 + k] = s / v;
        s += tmp[(Math.min(h - 1, y + r + 1) * w + x) * 3 + k] - tmp[(Math.max(0, y - r) * w + x) * 3 + k];
      }
    }
  }
}

/** Ruido del sensor (gris y un poco de color). */
export function ruido(img: Imagen, fuerza: number, semilla: number): void {
  const r = azar(semilla);
  pintar(img, (_x, _y, c) => {
    const n = (r() + r() + r() - 1.5) * fuerza;
    c[0] += n + (r() - 0.5) * fuerza * 0.4;
    c[1] += n + (r() - 0.5) * fuerza * 0.4;
    c[2] += n + (r() - 0.5) * fuerza * 0.4;
  });
}

/** Formulario: encabezado de color a lo ancho, casillas con líneas y renglones de texto. */
export function formulario(papel: RGB = [244, 243, 238], encabezado: RGB = [24, 40, 80], alBorde = false): (u: number, v: number, c: RGB) => void {
  return (u, v, c) => {
    let color: RGB = papel;
    const izq = alBorde ? 0 : 0.06;
    const der = alBorde ? 1 : 0.94;
    if (v > (alBorde ? 0 : 0.04) && v < 0.13 && u >= izq && u <= der) color = encabezado;
    else if (v > 0.18 && v < 0.6 && u > 0.06 && u < 0.94) {
      const fila = ((v - 0.18) / 0.06) % 1;
      if (fila < 0.04 || Math.abs(u - 0.4) < 0.002) color = [90, 90, 95];
      else if (fila > 0.35 && fila < 0.6 && u > 0.08 && u < 0.36 && (u * 40) % 1 < 0.75) color = [40, 40, 45];
    } else if (v > 0.65 && v < 0.92 && u > 0.08 && u < 0.92 && ((v - 0.65) / 0.03) % 1 < 0.35) color = [35, 35, 40];
    c[0] = color[0];
    c[1] = color[1];
    c[2] = color[2];
  };
}
