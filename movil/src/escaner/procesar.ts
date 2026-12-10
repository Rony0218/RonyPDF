/**
 * Escáner de documentos de RonyPDF Móvil.
 *
 * Detección de las 4 esquinas del documento, enderezado por perspectiva y filtros de aspecto.
 * Todo son funciones puras sobre imágenes RGBA con el mismo formato que ImageData, sin librerías,
 * para que corran igual en el navegador que en vitest bajo Node.
 */

export interface Imagen {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/**
 * Imagen creada por este módulo. Su búfer es un ArrayBuffer normal, así que sirve tal cual para
 * `new ImageData(img.data, img.width, img.height)`.
 */
export interface ImagenNueva extends Imagen {
  data: Uint8ClampedArray<ArrayBuffer>;
}

export type Punto = { x: number; y: number };
export type Filtro = 'original' | 'documento' | 'gris' | 'bn';

// ───────────────────────────── utilidades ─────────────────────────────

function validar(img: Imagen): void {
  const { width: w, height: h, data } = img;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || data.length < w * h * 4) {
    throw new RangeError(`Imagen inválida: ${w}×${h} con ${data.length} bytes`);
  }
}

function validarEsquinas(esquinas: Punto[]): void {
  if (esquinas.length !== 4 || esquinas.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
    throw new RangeError('Se necesitan exactamente 4 esquinas con coordenadas finitas');
  }
}

function crear(ancho: number, alto: number): ImagenNueva {
  return { width: ancho, height: alto, data: new Uint8ClampedArray(ancho * alto * 4) };
}

/** Luminancia (aprox. Rec. 601) de cada píxel en un plano de un byte. */
function luminancia(img: Imagen): Uint8Array {
  const n = img.width * img.height;
  const d = img.data;
  const out = new Uint8Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    out[p] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29 + 128) >> 8;
  }
  return out;
}

function distancia(a: Punto, b: Punto): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Área con signo (fórmula del cordón). Con y hacia abajo es positiva si el recorrido va en sentido horario en pantalla. */
function areaConSigno(q: Punto[]): number {
  let s = 0;
  for (let k = 0; k < q.length; k++) {
    const a = q[k];
    const b = q[(k + 1) % q.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

// ───────────────────────────── detección de esquinas ─────────────────────────────

/** Lado largo de la copia reducida sobre la que se busca el documento. */
const LADO_TRABAJO = 500;
/** Fracción mínima del cuadro que debe cubrir el documento. */
const AREA_MINIMA = 0.15;
/** Diferencia mínima (en niveles de gris) entre el papel y el fondo para intentar la búsqueda. */
const CONTRASTE_MINIMO = 24;

interface Reducida {
  w: number;
  h: number;
  /** Píxeles de la fuente por píxel de trabajo, en cada eje. */
  fx: number;
  fy: number;
  gris: Uint8Array;
  /** Croma (máx − mín de R, G, B): separa el papel blanco de una mesa de color con el mismo brillo. */
  croma: Uint8Array;
}

/** Buffers que se reutilizan en toda la búsqueda para no pedir memoria en cada paso. */
interface Buffers {
  mascara: Uint8Array;
  region: Uint8Array;
  aux: Uint8Array;
  cuenta: Uint16Array;
  etiquetas: Int32Array;
  pila: Int32Array;
}

/**
 * Busca las 4 esquinas del documento.
 *
 * Dos métodos proponen cuadriláteros y un mismo puntaje decide:
 *
 * 1. **Regiones claras:** copia reducida en gris → desenfoque → umbral de Otsu → cierre y apertura
 *    morfológicos → componentes claros → relleno de agujeros → envolvente convexa reducida a 4
 *    vértices → rectas ajustadas a cada borde. Muy preciso con papel sobre una mesa más oscura.
 * 2. **Rectas:** bordes (gradiente con supresión de no máximos) → transformada de Hough guiada por
 *    la dirección del gradiente → las rectas más fuertes, más los 4 lados del cuadro → cuadriláteros
 *    con dos pares de lados opuestos. Sirve cuando el brillo no separa la hoja de la mesa: mesa
 *    clara, sombra de la mano cruzando la hoja, mantel de cuadros, otra hoja debajo, encabezado
 *    oscuro pegado al borde, o una hoja que se sale del cuadro por un lado.
 *
 * El puntaje mira, a lo largo de cada lado, si hay un salto de brillo o de color entre lo de
 * adentro y lo de afuera, siempre del mismo lado. Gana el cuadrilátero con los bordes más firmes;
 * si otro casi igual de firme es más grande, gana ese (el borde del papel, no un recuadro impreso).
 *
 * Devuelve las esquinas en píxeles de la imagen original, en orden sup-izq, sup-der, inf-der, inf-izq,
 * o `null` si no hay un documento plausible. Una esquina que cae fuera de la foto se recorta al borde.
 */
export function detectarEsquinas(img: Imagen): Punto[] | null {
  return detectarConDetalle(img).esquinas;
}

/** Lo que vio el detector: cada candidato con su puntaje (para afinar el escáner con fotos de prueba). */
export interface DetalleDeteccion {
  esquinas: Punto[] | null;
  /** Escala de la imagen de trabajo a la original. */
  fx: number;
  fy: number;
  candidatos: { q: Punto[]; origen: 'regiones' | 'rectas'; puntaje: number; area: number; marco: number }[];
  /** Rectas de Hough elegidas: ángulo de la normal en grados, distancia al origen y votos. */
  rectas: { grados: number; rho: number; votos: number }[];
}

export function detectarConDetalle(img: Imagen): DetalleDeteccion {
  validar(img);
  const red = reducirAGris(img, LADO_TRABAJO);
  const { w, h } = red;
  const detalle: DetalleDeteccion = { esquinas: null, fx: red.fx, fy: red.fy, candidatos: [], rectas: [] };
  if (w < 16 || h < 16) return detalle;

  // Desenfoque fuerte: el texto se vuelve una mancha gris y el papel queda como una sola región.
  const radio = Math.max(1, Math.round(Math.min(w, h) / 180));
  const gris = desenfocar(desenfocar(red.gris, w, h, radio), w, h, radio);
  const croma = desenfocar(desenfocar(red.croma, w, h, radio), w, h, radio);

  const candidatos: Candidato[] = [];
  for (const q of candidatosPorRegiones(gris, w, h)) candidatos.push({ q, rectas: null });
  // Para las rectas, un desenfoque más fuerte funde los renglones de texto en bloques: si no, cada
  // renglón es una recta larga paralela al borde de la hoja y tapa a los bordes de verdad.
  // Se hace con decimales: redondear a enteros en cada pasada deja escalones de un nivel en la luz
  // pareja (un degradado de la lámpara), y cada escalón parece una recta larga.
  const radioRectas = Math.max(2, Math.round(Math.min(w, h) / 70));
  // Además se le resta la luz de fondo (un desenfoque muy amplio): una lámpara de lado suma un
  // degradado que tuerce la dirección de los bordes tenues, y entonces votan por la recta equivocada.
  const radioLuz = Math.max(8, Math.round(Math.min(w, h) / 10));
  const suave = (src: Uint8Array) => {
    // Parte del plano ya desenfocado: su redondeo deja escalones de un nivel, que las dos pasadas
    // anchas siguientes alisan (lo que importa es no volver a redondear al final).
    let f = desenfocarDecimal(src, w, h, radioRectas);
    f = desenfocarDecimal(f, w, h, radioRectas);
    const fondo = desenfocarDecimal(desenfocarDecimal(f, w, h, radioLuz), w, h, radioLuz);
    for (let i = 0; i < f.length; i++) f[i] -= fondo[i];
    return f;
  };
  const bordes = detectarBordes(suave(gris), suave(croma), w, h);
  for (const c of candidatosPorRectas(bordes, w, h, detalle.rectas)) candidatos.push(c);
  if (candidatos.length === 0) return detalle;

  const medida = prepararPuntaje(gris, croma, w, h);
  let elegido: (Candidato & { puntaje: number; area: number }) | null = null;
  const aceptados: (Candidato & { puntaje: number; area: number })[] = [];
  for (const c of candidatos) {
    const puntaje = puntuar(c.q, c.rectas, medida);
    detalle.candidatos.push({ q: c.q, origen: c.rectas ? 'rectas' : 'regiones', puntaje, area: areaConSigno(c.q) / (w * h), marco: c.rectas?.filter((l) => l.marco).length ?? 0 });
    if (puntaje < PUNTAJE_MINIMO) continue;
    aceptados.push({ ...c, puntaje, area: areaConSigno(c.q) });
  }
  if (aceptados.length === 0) return detalle;
  // El de mejor puntaje; luego, uno casi igual de firme que lo contiene (el borde del papel y no el
  // de un encabezado o un recuadro impreso adentro). Contenerlo es la clave: un cuadrilátero que
  // mezcla bordes de la hoja con los de otra hoja de abajo puede ser más grande, pero no la contiene.
  // Uno que se apoya en el marco de la foto tampoco le gana así a uno cerrado.
  const marcos = (c: Candidato) => c.rectas?.filter((l) => l.marco).length ?? 0;
  aceptados.sort((a, b) => b.puntaje - a.puntaje || b.area - a.area);
  elegido = aceptados[0];
  const mejor = elegido.puntaje;
  const holgura = 0.01 * Math.hypot(w, h);
  for (const c of aceptados) {
    if (c.puntaje < mejor - MARGEN_PUNTAJE) break;
    if (c.area > elegido.area * 1.02 && marcos(c) <= marcos(elegido) && contiene(c.q, elegido.q, holgura)) elegido = c;
  }
  let q = elegido!.q;
  if (elegido!.rectas) q = refinarConBordes(q, elegido!.rectas, bordes, w, h);
  const W = img.width;
  const H = img.height;
  detalle.esquinas = q.map((p) => ({
    x: Math.min(W, Math.max(0, p.x * red.fx)),
    y: Math.min(H, Math.max(0, p.y * red.fy)),
  }));
  return detalle;
}

/** Si el cuadrilátero convexo `q` (en sentido horario) contiene los vértices de `p`, con una holgura en píxeles. */
function contiene(q: Punto[], p: Punto[], holgura: number): boolean {
  for (let k = 0; k < 4; k++) {
    const a = q[k];
    const b = q[(k + 1) % 4];
    const largo = distancia(a, b) || 1;
    for (const v of p) {
      // Con y hacia abajo y sentido horario, el interior queda a la derecha de a→b: producto cruz ≥ 0.
      if (((b.x - a.x) * (v.y - a.y) - (b.y - a.y) * (v.x - a.x)) / largo < -holgura) return false;
    }
  }
  return true;
}

interface Candidato {
  /** Cuadrilátero en coordenadas de trabajo, ordenado. */
  q: Punto[];
  /** Si salió de las rectas: la recta de cada lado (el lado k va de q[k] a q[k+1]). */
  rectas: Lado[] | null;
}

/** Puntaje mínimo (fracción de cada lado con un borde de verdad, en promedio) para aceptar. */
const PUNTAJE_MINIMO = 0.62;
/** Un candidato que contiene al mejor gana si su puntaje está a menos de esto. */
const MARGEN_PUNTAJE = 0.08;

/** Umbrales de Otsu sobre el gris y, para cada uno, los cuadriláteros de las regiones claras. */
function candidatosPorRegiones(gris: Uint8Array, w: number, h: number): Punto[][] {
  const hist = new Uint32Array(256);
  for (let p = 0; p < gris.length; p++) hist[gris[p]]++;

  // Umbral principal (papel contra fondo) y, de respaldo, un segundo nivel dentro de la clase clara:
  // sirve cuando hay un objeto muy oscuro en el cuadro y la mesa clara quedó del lado del papel.
  const umbrales: number[] = [];
  const corte = otsu(hist, 0, 255);
  if (corte) {
    if (corte.m1 - corte.m0 >= CONTRASTE_MINIMO) umbrales.push((corte.m0 + corte.m1) / 2);
    const claro = otsu(hist, corte.t + 1, 255);
    if (claro && claro.m1 - claro.m0 >= CONTRASTE_MINIMO) umbrales.push((claro.m0 + claro.m1) / 2);
  }
  if (umbrales.length === 0) return [];

  const n = w * h;
  const b: Buffers = {
    mascara: new Uint8Array(n),
    region: new Uint8Array(n),
    aux: new Uint8Array(n),
    cuenta: new Uint16Array(w),
    etiquetas: new Int32Array(n),
    pila: new Int32Array(n),
  };
  const out: Punto[][] = [];
  for (const umbral of umbrales) out.push(...buscarDocumento(gris, w, h, umbral, b));
  return out;
}

/**
 * Copia reducida en gris (lado largo ≈ `lado`) promediando bloques. Con bloques grandes basta leer
 * un píxel de cada `paso` por eje: el desenfoque posterior borra la diferencia y así una foto de
 * 12 MP se recorre en pocos milisegundos.
 */
function reducirAGris(img: Imagen, lado: number): Reducida {
  const W = img.width;
  const H = img.height;
  const d = img.data;
  const escala = Math.max(1, Math.max(W, H) / lado);
  const w = Math.max(1, Math.round(W / escala));
  const h = Math.max(1, Math.round(H / escala));
  const fx = W / w;
  const fy = H / h;
  const paso = Math.max(1, Math.floor(Math.min(fx, fy) / 3));

  const nx = Math.ceil(W / paso);
  const mapaX = new Int32Array(nx);
  for (let k = 0; k < nx; k++) mapaX[k] = Math.min(w - 1, Math.floor((k * paso) / fx));

  const suma = new Uint32Array(w * h);
  const sumaC = new Uint32Array(w * h);
  const cuenta = new Uint32Array(w * h);
  const salto = 4 * paso;
  for (let y = 0; y < H; y += paso) {
    const fila = Math.min(h - 1, Math.floor(y / fy)) * w;
    let i = y * W * 4;
    for (let k = 0; k < nx; k++, i += salto) {
      const o = fila + mapaX[k];
      const r = d[i];
      const g = d[i + 1];
      const bl = d[i + 2];
      suma[o] += r * 77 + g * 150 + bl * 29;
      sumaC[o] += Math.max(r, g, bl) - Math.min(r, g, bl);
      cuenta[o]++;
    }
  }
  const gris = new Uint8Array(w * h);
  const croma = new Uint8Array(w * h);
  for (let o = 0; o < w * h; o++) {
    gris[o] = cuenta[o] ? Math.round(suma[o] / (cuenta[o] * 256)) : 0;
    croma[o] = cuenta[o] ? Math.round(sumaC[o] / cuenta[o]) : 0;
  }
  return { w, h, fx, fy, gris, croma };
}

/** Desenfoque de caja separable de radio `r` con bordes replicados, redondeado a enteros. */
function desenfocar(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const f = desenfocarDecimal(src, w, h, r);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = (f[i] + 0.5) | 0;
  return out;
}

/**
 * Desenfoque de caja separable de radio `r`, con decimales (sin redondear) y bordes replicados.
 * Sumas deslizantes: cuesta lo mismo sea cual sea r. La pasada vertical recorre fila por fila
 * (memoria contigua), que en un celular es varias veces más rápido que ir columna por columna.
 */
function desenfocarDecimal(src: ArrayLike<number>, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const inv = 1 / (2 * r + 1);
  const ux = w - 1;
  for (let y = 0; y < h; y++) {
    const b = y * w;
    let s = src[b] * (r + 1);
    for (let k = 1; k <= r; k++) s += src[b + (k < ux ? k : ux)];
    for (let x = 0; x < w; x++) {
      tmp[b + x] = s * inv;
      const xa = x + r + 1;
      const xq = x - r;
      s += src[b + (xa < ux ? xa : ux)] - src[b + (xq > 0 ? xq : 0)];
    }
  }
  const uy = h - 1;
  const suma = new Float64Array(w);
  for (let x = 0; x < w; x++) suma[x] = tmp[x] * (r + 1);
  for (let k = 1; k <= r; k++) {
    const f = (k < uy ? k : uy) * w;
    for (let x = 0; x < w; x++) suma[x] += tmp[f + x];
  }
  for (let y = 0; y < h; y++) {
    const b = y * w;
    for (let x = 0; x < w; x++) out[b + x] = suma[x] * inv;
    const ya = y + r + 1;
    const yq = y - r;
    const fa = (ya < uy ? ya : uy) * w;
    const fq = (yq > 0 ? yq : 0) * w;
    for (let x = 0; x < w; x++) suma[x] += tmp[fa + x] - tmp[fq + x];
  }
  return out;
}

interface Corte {
  /** Último nivel de la clase oscura. */
  t: number;
  /** Media de la clase oscura y de la clara. */
  m0: number;
  m1: number;
}

/** Umbral de Otsu sobre los niveles [lo, hi] del histograma. Si hay una meseta de empates, toma su centro. */
function otsu(hist: Uint32Array, lo: number, hi: number): Corte | null {
  let n = 0;
  let s = 0;
  for (let v = lo; v <= hi; v++) {
    n += hist[v];
    s += v * hist[v];
  }
  if (n === 0) return null;
  let n0 = 0;
  let s0 = 0;
  let mejor = -1;
  let primero = -1;
  let ultimo = -1;
  for (let v = lo; v < hi; v++) {
    n0 += hist[v];
    s0 += v * hist[v];
    const n1 = n - n0;
    if (n0 === 0 || n1 === 0) continue;
    const dm = (s - s0) / n1 - s0 / n0;
    const entre = n0 * n1 * dm * dm;
    if (entre > mejor * (1 + 1e-9)) {
      mejor = entre;
      primero = ultimo = v;
    } else if (entre >= mejor * (1 - 1e-9)) {
      ultimo = v;
    }
  }
  if (primero < 0) return null;
  const t = Math.round((primero + ultimo) / 2);
  let a = 0;
  let sa = 0;
  for (let v = lo; v <= t; v++) {
    a += hist[v];
    sa += v * hist[v];
  }
  if (a === 0 || a === n) return null;
  return { t, m0: sa / a, m1: (s - sa) / (n - a) };
}

/** Cuadriláteros plausibles de las regiones claras con un umbral dado, en coordenadas de trabajo. */
function buscarDocumento(gris: Uint8Array, w: number, h: number, umbral: number, b: Buffers): Punto[][] {
  const n = w * h;
  const m = b.mascara;
  for (let p = 0; p < n; p++) m[p] = gris[p] > umbral ? 1 : 0;

  // Cierre (tapa texto y muescas pequeñas) y luego apertura (corta puentes finos hacia otros objetos claros).
  const r = Math.max(1, Math.round(Math.min(w, h) / 125));
  morfologia(m, w, h, r, true, b);
  morfologia(m, w, h, r, false, b);
  morfologia(m, w, h, r, false, b);
  morfologia(m, w, h, r, true, b);

  const areas = etiquetar(m, w, h, b.etiquetas, b.pila);
  const candidatos: { id: number; area: number }[] = [];
  for (let k = 0; k < areas.length; k++) {
    if (areas[k] >= 0.05 * n) candidatos.push({ id: k + 1, area: areas[k] });
  }
  candidatos.sort((x, y) => y.area - x.area);
  const out: Punto[][] = [];
  for (const c of candidatos.slice(0, 4)) {
    const q = evaluarRegion(c.id, w, h, b);
    if (q) out.push(q);
  }
  return out;
}

/**
 * Dilata (`crecer`) o erosiona una máscara binaria con un cuadrado de lado 2r+1, en el sitio.
 * Separable y con sumas deslizantes: cuesta lo mismo sea cual sea r. Fuera del cuadro cuenta como
 * fondo al dilatar y como región al erosionar, para que lo que toca el borde no se encoja.
 */
function morfologia(m: Uint8Array, w: number, h: number, r: number, crecer: boolean, b: Buffers): void {
  const tmp = b.aux;
  for (let y = 0; y < h; y++) {
    const base = y * w;
    let c = 0;
    for (let k = 0; k <= Math.min(r, w - 1); k++) c += m[base + k];
    for (let x = 0; x < w; x++) {
      const total = Math.min(x + r, w - 1) - Math.max(x - r, 0) + 1;
      tmp[base + x] = crecer ? (c > 0 ? 1 : 0) : c === total ? 1 : 0;
      if (x + r + 1 < w) c += m[base + x + r + 1];
      if (x - r >= 0) c -= m[base + x - r];
    }
  }
  const cuenta = b.cuenta;
  cuenta.fill(0);
  for (let y = 0; y <= Math.min(r, h - 1); y++) {
    const base = y * w;
    for (let x = 0; x < w; x++) cuenta[x] += tmp[base + x];
  }
  for (let y = 0; y < h; y++) {
    const total = Math.min(y + r, h - 1) - Math.max(y - r, 0) + 1;
    const base = y * w;
    for (let x = 0; x < w; x++) {
      m[base + x] = crecer ? (cuenta[x] > 0 ? 1 : 0) : cuenta[x] === total ? 1 : 0;
    }
    if (y + r + 1 < h) {
      const sumar = (y + r + 1) * w;
      for (let x = 0; x < w; x++) cuenta[x] += tmp[sumar + x];
    }
    if (y - r >= 0) {
      const restar = (y - r) * w;
      for (let x = 0; x < w; x++) cuenta[x] -= tmp[restar + x];
    }
  }
}

/** Componentes conexos (vecindad 4). Escribe la etiqueta (1, 2, …) de cada píxel y devuelve sus áreas. */
function etiquetar(m: Uint8Array, w: number, h: number, etiquetas: Int32Array, pila: Int32Array): number[] {
  const n = w * h;
  const areas: number[] = [];
  etiquetas.fill(0);
  let id = 0;
  for (let p0 = 0; p0 < n; p0++) {
    if (!m[p0] || etiquetas[p0]) continue;
    id++;
    let area = 0;
    let tope = 0;
    etiquetas[p0] = id;
    pila[tope++] = p0;
    while (tope > 0) {
      const p = pila[--tope];
      area++;
      const x = p % w;
      if (x > 0 && m[p - 1] && !etiquetas[p - 1]) {
        etiquetas[p - 1] = id;
        pila[tope++] = p - 1;
      }
      if (x < w - 1 && m[p + 1] && !etiquetas[p + 1]) {
        etiquetas[p + 1] = id;
        pila[tope++] = p + 1;
      }
      if (p >= w && m[p - w] && !etiquetas[p - w]) {
        etiquetas[p - w] = id;
        pila[tope++] = p - w;
      }
      if (p + w < n && m[p + w] && !etiquetas[p + w]) {
        etiquetas[p + w] = id;
        pila[tope++] = p + w;
      }
    }
    areas.push(area);
  }
  return areas;
}

/** Revisa si un componente es un documento plausible y, si lo es, devuelve su cuadrilátero ordenado. */
function evaluarRegion(id: number, w: number, h: number, b: Buffers): Punto[] | null {
  const n = w * h;
  const reg = b.region;
  const et = b.etiquetas;
  for (let p = 0; p < n; p++) reg[p] = et[p] === id ? 1 : 0;

  const area = rellenarAgujeros(reg, w, h, b);
  if (area < AREA_MINIMA * n) return null;

  // Si más de una cuarta parte del contorno va pegada al borde del cuadro, la región es parte del
  // fondo (una mesa clara con la luz desigual, una mitad clara de la foto) o un documento que no
  // cabe: no hay bordes de verdad que ajustar. Un documento con una esquina cortada pasa sin problema.
  const borde = puntosDeBorde(reg, w, h);
  if (borde.enMarco > 0.25 * borde.n) return null;

  const envolvente = envolventeConvexa(reg, w, h);
  if (envolvente.length < 4) return null;
  let q = reducirACuatro(envolvente);
  q = refinarConRectas(q, envolvente, borde, w, h);
  q = q.map((p) => ({ x: Math.min(w, Math.max(0, p.x)), y: Math.min(h, Math.max(0, p.y)) }));
  q = ordenar(q);
  return esPlausible(q, w, h, area) ? q : null;
}

/** Rellena los agujeros de la región (lo que no se alcanza desde el borde del cuadro) y devuelve su área. */
function rellenarAgujeros(reg: Uint8Array, w: number, h: number, b: Buffers): number {
  const n = w * h;
  const fuera = b.aux;
  const pila = b.pila;
  fuera.fill(0);
  let tope = 0;
  const sembrar = (p: number) => {
    if (!reg[p] && !fuera[p]) {
      fuera[p] = 1;
      pila[tope++] = p;
    }
  };
  for (let x = 0; x < w; x++) {
    sembrar(x);
    sembrar((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    sembrar(y * w);
    sembrar(y * w + w - 1);
  }
  while (tope > 0) {
    const p = pila[--tope];
    const x = p % w;
    if (x > 0 && !reg[p - 1] && !fuera[p - 1]) {
      fuera[p - 1] = 1;
      pila[tope++] = p - 1;
    }
    if (x < w - 1 && !reg[p + 1] && !fuera[p + 1]) {
      fuera[p + 1] = 1;
      pila[tope++] = p + 1;
    }
    if (p >= w && !reg[p - w] && !fuera[p - w]) {
      fuera[p - w] = 1;
      pila[tope++] = p - w;
    }
    if (p + w < n && !reg[p + w] && !fuera[p + w]) {
      fuera[p + w] = 1;
      pila[tope++] = p + w;
    }
  }
  let area = 0;
  for (let p = 0; p < n; p++) {
    const dentro = fuera[p] ? 0 : 1;
    reg[p] = dentro;
    area += dentro;
  }
  return area;
}

/**
 * Envolvente convexa de la región (cadena monótona de Andrew). Basta con las esquinas de los
 * píxeles extremos de cada fila: la envolvente de la región es la de esos puntos.
 */
function envolventeConvexa(reg: Uint8Array, w: number, h: number): Punto[] {
  const alto1 = h + 1;
  const claves = new Float64Array(4 * h);
  let k = 0;
  for (let y = 0; y < h; y++) {
    const base = y * w;
    let xi = 0;
    while (xi < w && !reg[base + xi]) xi++;
    if (xi === w) continue;
    let xd = w - 1;
    while (!reg[base + xd]) xd--;
    claves[k++] = xi * alto1 + y;
    claves[k++] = xi * alto1 + y + 1;
    claves[k++] = (xd + 1) * alto1 + y;
    claves[k++] = (xd + 1) * alto1 + y + 1;
  }
  // Ordenar por x y luego por y (las claves codifican ambas) y quitar repetidos.
  const orden = claves.subarray(0, k).sort();
  const pts: Punto[] = [];
  for (let i = 0; i < orden.length; i++) {
    if (i > 0 && orden[i] === orden[i - 1]) continue;
    pts.push({ x: Math.floor(orden[i] / alto1), y: orden[i] % alto1 });
  }
  if (pts.length < 3) return pts;
  const giro = (o: Punto, a: Punto, c: Punto) => (a.x - o.x) * (c.y - o.y) - (a.y - o.y) * (c.x - o.x);
  const inferior: Punto[] = [];
  for (const p of pts) {
    while (inferior.length >= 2 && giro(inferior[inferior.length - 2], inferior[inferior.length - 1], p) <= 0) inferior.pop();
    inferior.push(p);
  }
  const superior: Punto[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (superior.length >= 2 && giro(superior[superior.length - 2], superior[superior.length - 1], p) <= 0) superior.pop();
    superior.push(p);
  }
  inferior.pop();
  superior.pop();
  return inferior.concat(superior);
}

/** Reduce un polígono convexo a 4 vértices quitando cada vez el que menos área aporta. */
function reducirACuatro(poligono: Punto[]): Punto[] {
  const p = poligono.slice();
  while (p.length > 4) {
    let menor = Infinity;
    let quitar = 0;
    for (let i = 0; i < p.length; i++) {
      const a = p[(i + p.length - 1) % p.length];
      const c = p[(i + 1) % p.length];
      const v = p[i];
      const area = Math.abs((v.x - a.x) * (c.y - a.y) - (c.x - a.x) * (v.y - a.y));
      if (area < menor) {
        menor = area;
        quitar = i;
      }
    }
    p.splice(quitar, 1);
  }
  return p;
}

interface Recta {
  px: number;
  py: number;
  dx: number;
  dy: number;
}

/**
 * Ajusta una recta a los puntos de borde de cada lado del cuadrilátero aproximado (solo el tramo
 * central, para no contar las puntas redondeadas) y toma como esquinas los cruces de esas rectas.
 * Así una cédula con esquinas redondeadas o una punta mordida por la morfología quedan bien.
 *
 * Cada lado arranca de dos rectas y se queda con la que reúne más puntos al final: la cuerda entre
 * los dos vértices y una paralela a ella que toca la envolvente por fuera. La segunda hace falta
 * con esquinas redondeadas: ahí la reducción a 4 vértices deja los extremos de los arcos, y la
 * cuerda del lado corto queda un radio de esquina por dentro del borde real.
 */
function refinarConRectas(q: Punto[], envolvente: Punto[], borde: PuntosDeBorde, w: number, h: number): Punto[] {
  const { xs, ys, n } = borde;
  const diag = Math.hypot(w, h);
  const tolerancias = [Math.max(3, 0.012 * diag), Math.max(2, 0.006 * diag), Math.max(1.5, 0.004 * diag)];
  const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
  const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
  const rectas: Recta[] = [];
  for (let k = 0; k < 4; k++) {
    const a = q[k];
    const b = q[(k + 1) % 4];
    const largo = distancia(a, b);
    if (largo < 4) {
      rectas.push({ px: a.x, py: a.y, dx: 1, dy: 0 });
      continue;
    }
    const ux = (b.x - a.x) / largo;
    const uy = (b.y - a.y) / largo;
    // Normal hacia afuera del cuadrilátero.
    let nx = -uy;
    let ny = ux;
    if ((cx - a.x) * nx + (cy - a.y) * ny > 0) {
      nx = -nx;
      ny = -ny;
    }
    let salida = 0;
    for (const v of envolvente) salida = Math.max(salida, (v.x - a.x) * nx + (v.y - a.y) * ny);
    const cuerda = ajustarLado(a, ux, uy, largo, { px: a.x, py: a.y, dx: ux, dy: uy }, xs, ys, n, tolerancias);
    const tangente = ajustarLado(a, ux, uy, largo, { px: a.x + salida * nx, py: a.y + salida * ny, dx: ux, dy: uy }, xs, ys, n, tolerancias);
    rectas.push(tangente.puntos > cuerda.puntos ? tangente.recta : cuerda.recta);
  }
  return q.map((p, k) => {
    const c = cruce(rectas[(k + 3) % 4], rectas[k]);
    return c && distancia(c, p) <= 0.08 * diag ? c : p;
  });
}

interface PuntosDeBorde {
  xs: Float32Array;
  ys: Float32Array;
  n: number;
  /** Cuántos de esos puntos están sobre el borde del cuadro. */
  enMarco: number;
}

/** Puntos medios de las aristas entre la región y lo de afuera (borde "de grieta", sin sesgo de medio píxel). */
function puntosDeBorde(reg: Uint8Array, w: number, h: number): PuntosDeBorde {
  let n = 0;
  let enMarco = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0, p = y * w; x < w; x++, p++) {
      if (!reg[p]) continue;
      if (x === 0) enMarco++;
      else if (!reg[p - 1]) n++;
      if (x === w - 1) enMarco++;
      else if (!reg[p + 1]) n++;
      if (y === 0) enMarco++;
      else if (!reg[p - w]) n++;
      if (y === h - 1) enMarco++;
      else if (!reg[p + w]) n++;
    }
  }
  n += enMarco;
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  let k = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0, p = y * w; x < w; x++, p++) {
      if (!reg[p]) continue;
      if (x === 0 || !reg[p - 1]) {
        xs[k] = x;
        ys[k++] = y + 0.5;
      }
      if (x === w - 1 || !reg[p + 1]) {
        xs[k] = x + 1;
        ys[k++] = y + 0.5;
      }
      if (y === 0 || !reg[p - w]) {
        xs[k] = x + 0.5;
        ys[k++] = y;
      }
      if (y === h - 1 || !reg[p + w]) {
        xs[k] = x + 0.5;
        ys[k++] = y + 1;
      }
    }
  }
  return { xs, ys, n, enMarco };
}

/**
 * Recta por mínimos cuadrados totales (eje principal) en varias pasadas de tolerancia decreciente,
 * partiendo de `inicial`. Solo cuenta los puntos cuya proyección cae en el tramo central del lado
 * que empieza en `a` con dirección (ux, uy). Devuelve la recta y cuántos puntos la sostienen.
 */
function ajustarLado(
  a: Punto,
  ux: number,
  uy: number,
  largo: number,
  inicial: Recta,
  xs: Float32Array,
  ys: Float32Array,
  n: number,
  tolerancias: number[],
): { recta: Recta; puntos: number } {
  const desde = 0.12 * largo;
  const hasta = 0.88 * largo;
  let recta = inicial;
  let puntos = 0;
  for (const tol of tolerancias) {
    const nx = -recta.dy;
    const ny = recta.dx;
    let c = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    for (let k = 0; k < n; k++) {
      const x = xs[k];
      const y = ys[k];
      const t = (x - a.x) * ux + (y - a.y) * uy;
      if (t < desde || t > hasta) continue;
      const d = (x - recta.px) * nx + (y - recta.py) * ny;
      if (d > tol || d < -tol) continue;
      c++;
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
      syy += y * y;
    }
    if (c < 8) return { recta, puntos: 0 };
    const mx = sx / c;
    const my = sy / c;
    const angulo = 0.5 * Math.atan2(2 * (sxy / c - mx * my), sxx / c - mx * mx - (syy / c - my * my));
    let dx = Math.cos(angulo);
    let dy = Math.sin(angulo);
    if (dx * ux + dy * uy < 0) {
      dx = -dx;
      dy = -dy;
    }
    // Si la recta ajustada se desvía mucho del lado aproximado, los puntos no eran ese borde.
    if (dx * ux + dy * uy < 0.94) return { recta: inicial, puntos: 0 };
    recta = { px: mx, py: my, dx, dy };
    puntos = c;
  }
  return { recta, puntos };
}

function cruce(r1: Recta, r2: Recta, minimo = 0.2): Punto | null {
  const den = r1.dx * r2.dy - r1.dy * r2.dx;
  if (Math.abs(den) <= minimo || den === 0) return null; // casi paralelas: el cruce no es fiable
  const t = ((r2.px - r1.px) * r2.dy - (r2.py - r1.py) * r2.dx) / den;
  return { x: r1.px + t * r1.dx, y: r1.py + t * r1.dy };
}

/**
 * Ordena el cuadrilátero como sup-izq, sup-der, inf-der, inf-izq: sentido horario en pantalla y,
 * de los 4 arranques posibles, el que mejor apunta cada esquina hacia su diagonal.
 */
function ordenar(q: Punto[]): Punto[] {
  const p = areaConSigno(q) < 0 ? [q[0], q[3], q[2], q[1]] : q.slice();
  const inicio = rotacionOrdenada(p);
  return [0, 1, 2, 3].map((i) => p[(i + inicio) % 4]);
}

/** Para un cuadrilátero ya en sentido horario, cuál vértice va primero (el de arriba a la izquierda). */
function rotacionOrdenada(p: Punto[]): number {
  const cx = (p[0].x + p[1].x + p[2].x + p[3].x) / 4;
  const cy = (p[0].y + p[1].y + p[2].y + p[3].y) / 4;
  const dirs = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  let mejor = -Infinity;
  let inicio = 0;
  for (let k = 0; k < 4; k++) {
    let s = 0;
    for (let i = 0; i < 4; i++) {
      const v = p[(i + k) % 4];
      s += (v.x - cx) * dirs[i][0] + (v.y - cy) * dirs[i][1];
    }
    if (s > mejor) {
      mejor = s;
      inicio = k;
    }
  }
  return inicio;
}

/** Forma plausible y que la región lo llene. */
function esPlausible(q: Punto[], w: number, h: number, areaRegion: number): boolean {
  const area = areaConSigno(q);
  const relleno = areaRegion / area;
  return relleno >= 0.8 && relleno <= 1.15 && formaPlausible(q, w, h);
}

/** Convexo y en sentido horario, ángulos entre 25° y 155°, lados no diminutos y área suficiente. */
function formaPlausible(q: Punto[], w: number, h: number): boolean {
  if (areaConSigno(q) < AREA_MINIMA * w * h) return false;
  const ladoMinimo = 0.04 * Math.max(w, h);
  const cosLimite = Math.cos((25 * Math.PI) / 180);
  for (let k = 0; k < 4; k++) {
    const a = q[(k + 3) % 4];
    const v = q[k];
    const c = q[(k + 1) % 4];
    const e1x = v.x - a.x;
    const e1y = v.y - a.y;
    const e2x = c.x - v.x;
    const e2y = c.y - v.y;
    const l1 = Math.hypot(e1x, e1y);
    const l2 = Math.hypot(e2x, e2y);
    if (l2 < ladoMinimo) return false;
    if (e1x * e2y - e1y * e2x <= 0) return false; // no convexo
    const cosInterior = -(e1x * e2x + e1y * e2y) / (l1 * l2);
    if (Math.abs(cosInterior) > cosLimite) return false; // ángulo menor de 25° o mayor de 155°
  }
  return true;
}

// ───────────────────────────── detección por rectas ─────────────────────────────

/** Puntos de borde: centro del píxel y dirección unitaria del gradiente (de oscuro a claro). */
interface Bordes {
  xs: Float32Array;
  ys: Float32Array;
  nx: Float32Array;
  ny: Float32Array;
  n: number;
}

/**
 * Bordes finos: gradiente de Sobel en el gris y en el croma (gana el más fuerte en cada píxel),
 * supresión de no máximos a lo largo del gradiente y un umbral que se adapta al ruido de la foto.
 */
function detectarBordes(gris: Float32Array, croma: Float32Array, w: number, h: number): Bordes {
  const n = w * h;
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  const mag = new Float32Array(n);
  const hist = new Uint32Array(1024);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1, p = y * w + 1; x < w - 1; x++, p++) {
      let ax = (gris[p - w + 1] + 2 * gris[p + 1] + gris[p + w + 1] - gris[p - w - 1] - 2 * gris[p - 1] - gris[p + w - 1]) / 8;
      let ay = (gris[p + w - 1] + 2 * gris[p + w] + gris[p + w + 1] - gris[p - w - 1] - 2 * gris[p - w] - gris[p - w + 1]) / 8;
      const cx = (croma[p - w + 1] + 2 * croma[p + 1] + croma[p + w + 1] - croma[p - w - 1] - 2 * croma[p - 1] - croma[p + w - 1]) / 8;
      const cy = (croma[p + w - 1] + 2 * croma[p + w] + croma[p + w + 1] - croma[p - w - 1] - 2 * croma[p - w] - croma[p - w + 1]) / 8;
      let m = Math.sqrt(ax * ax + ay * ay);
      const mc = Math.sqrt(cx * cx + cy * cy);
      if (mc > m) {
        ax = cx;
        ay = cy;
        m = mc;
      }
      gx[p] = ax;
      gy[p] = ay;
      mag[p] = m;
      hist[Math.min(1023, (m * 16) | 0)]++;
    }
  }
  // Buena parte de la foto es pareja (papel, mesa): el gradiente del 30 % más parejo mide el ruido.
  // (La mediana no sirve con un mantel de cuadros o una tela con dibujo, que no tienen nada parejo.)
  const total = (w - 2) * (h - 2);
  let acum = 0;
  let p30 = 0;
  while (p30 < 1023 && acum + hist[p30] < 0.3 * total) acum += hist[p30++];
  const umbral = Math.max(0.4, (2 * (p30 + 0.5)) / 16);

  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  const nxs = new Float32Array(n);
  const nys = new Float32Array(n);
  let k = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2, p = y * w + 2; x < w - 2; x++, p++) {
      const m = mag[p];
      if (m < umbral) continue;
      const ax = Math.abs(gx[p]);
      const ay = Math.abs(gy[p]);
      let a: number;
      let b: number;
      if (ax > 2.414 * ay) {
        a = mag[p - 1];
        b = mag[p + 1];
      } else if (ay > 2.414 * ax) {
        a = mag[p - w];
        b = mag[p + w];
      } else if (gx[p] * gy[p] > 0) {
        a = mag[p - w - 1];
        b = mag[p + w + 1];
      } else {
        a = mag[p - w + 1];
        b = mag[p + w - 1];
      }
      if (m < a || m <= b) continue;
      xs[k] = x + 0.5;
      ys[k] = y + 0.5;
      nxs[k] = gx[p] / m;
      nys[k] = gy[p] / m;
      k++;
    }
  }
  return { xs, ys, nx: nxs, ny: nys, n: k };
}

interface Lado {
  recta: Recta;
  /** El lado es el borde de la foto (la hoja se sale del cuadro por ahí). */
  marco: boolean;
}

interface RectaHough extends Lado {
  /** Ángulo de la normal, en [0, π). */
  theta: number;
}

/** Pasos del ángulo en la transformada de Hough (1° cada uno). */
const PASOS_ANGULO = 180;
/** Cuántas rectas fuertes se combinan entre sí, y cuántas como mucho con casi la misma dirección. */
const MAX_RECTAS = 36;
const MAX_POR_DIRECCION = 6;

/**
 * Transformada de Hough guiada por el gradiente: cada punto de borde vota solo por las rectas de
 * su propia dirección (±4°), con su posición repartida entre los dos ρ vecinos. Luego se toman las
 * rectas más votadas (sin repetir casi la misma) y se arman cuadriláteros con dos pares de lados
 * opuestos; los 4 lados del cuadro entran como rectas "de marco" (a lo sumo una por cuadrilátero).
 */
function candidatosPorRectas(b: Bordes, w: number, h: number, informe?: DetalleDeteccion['rectas']): Candidato[] {
  const D = Math.ceil(Math.hypot(w, h)) + 1;
  const NR = 2 * D + 1;
  const acc = new Float32Array(PASOS_ANGULO * NR);
  const cos = new Float32Array(PASOS_ANGULO);
  const sin = new Float32Array(PASOS_ANGULO);
  for (let t = 0; t < PASOS_ANGULO; t++) {
    cos[t] = Math.cos((t * Math.PI) / PASOS_ANGULO);
    sin[t] = Math.sin((t * Math.PI) / PASOS_ANGULO);
  }
  for (let k = 0; k < b.n; k++) {
    let theta = Math.atan2(b.ny[k], b.nx[k]);
    if (theta < 0) theta += Math.PI;
    const t0 = Math.round((theta * PASOS_ANGULO) / Math.PI);
    const x = b.xs[k];
    const y = b.ys[k];
    for (let dt = -4; dt <= 4; dt++) {
      const t = (t0 + dt + 2 * PASOS_ANGULO) % PASOS_ANGULO;
      const rho = x * cos[t] + y * sin[t] + D;
      const r0 = Math.floor(rho);
      const f = rho - r0;
      const peso = 1 - Math.abs(dt) * 0.1;
      acc[t * NR + r0] += peso * (1 - f);
      acc[t * NR + r0 + 1] += peso * f;
    }
  }

  // Picos: máximos locales con votos suficientes, de mayor a menor, sin repetir casi la misma recta.
  const minVotos = Math.max(12, 0.06 * Math.min(w, h));
  const picos: { t: number; r: number; v: number }[] = [];
  for (let t = 0; t < PASOS_ANGULO; t++) {
    const fila = t * NR;
    for (let r = 1; r < NR - 1; r++) {
      const v = acc[fila + r];
      if (v < minVotos) continue;
      let esMax = true;
      for (let dt = -1; dt <= 1 && esMax; dt++) {
        const tt = t + dt;
        if (tt < 0 || tt >= PASOS_ANGULO) continue;
        for (let dr = -1; dr <= 1; dr++) {
          if ((dt || dr) && acc[tt * NR + r + dr] > v) {
            esMax = false;
            break;
          }
        }
      }
      if (esMax) picos.push({ t, r: r - D, v });
    }
  }
  picos.sort((a, c) => c.v - a.v);
  const rectas: RectaHough[] = [];
  // Cuántas rectas hay ya en cada franja de 6° de dirección: los renglones de texto, las vetas o los
  // cuadros de un mantel dan muchas rectas paralelas, y no pueden tapar a los otros lados de la hoja.
  const porDireccion = new Uint8Array(30);
  for (const pk of picos) {
    if (rectas.length >= MAX_RECTAS) break;
    const franja = Math.floor(((pk.t + 3) % PASOS_ANGULO) / 6);
    if (porDireccion[franja] >= MAX_POR_DIRECCION) continue;
    const theta = (pk.t * Math.PI) / PASOS_ANGULO;
    const repetida = rectas.some((r) => {
      let dth = Math.abs(r.theta - theta);
      let rho = pk.r;
      if (dth > Math.PI / 2) {
        dth = Math.PI - dth;
        rho = -rho; // la misma recta vista desde el otro extremo del rango de ángulos
      }
      const rr = r.recta.px * Math.cos(r.theta) + r.recta.py * Math.sin(r.theta);
      return dth < (4 * Math.PI) / 180 && Math.abs(rr - rho) < 0.02 * D;
    });
    if (repetida) continue;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    rectas.push({ recta: { px: pk.r * c, py: pk.r * s, dx: -s, dy: c }, marco: false, theta });
    porDireccion[franja]++;
    informe?.push({ grados: pk.t, rho: pk.r, votos: Math.round(pk.v) });
  }
  rectas.push(
    { recta: { px: 0, py: 0, dx: 0, dy: 1 }, marco: true, theta: 0 },
    { recta: { px: w, py: 0, dx: 0, dy: 1 }, marco: true, theta: 0 },
    { recta: { px: 0, py: 0, dx: 1, dy: 0 }, marco: true, theta: Math.PI / 2 },
    { recta: { px: 0, py: h, dx: 1, dy: 0 }, marco: true, theta: Math.PI / 2 },
  );

  // Pares de lados opuestos: casi paralelos y sin cruzarse cerca de la foto.
  const pares: { a: number; b: number; dir: number }[] = [];
  const holgura = 0.15;
  for (let i = 0; i < rectas.length; i++) {
    for (let j = i + 1; j < rectas.length; j++) {
      if (rectas[i].marco && rectas[j].marco) continue;
      let dth = Math.abs(rectas[i].theta - rectas[j].theta);
      if (dth > Math.PI / 2) dth = Math.PI - dth;
      if (dth > (40 * Math.PI) / 180) continue;
      const c = cruce(rectas[i].recta, rectas[j].recta, 0);
      if (c && c.x > -holgura * w && c.x < (1 + holgura) * w && c.y > -holgura * h && c.y < (1 + holgura) * h) continue;
      const s2 = Math.sin(2 * rectas[i].theta) + Math.sin(2 * rectas[j].theta);
      const c2 = Math.cos(2 * rectas[i].theta) + Math.cos(2 * rectas[j].theta);
      pares.push({ a: i, b: j, dir: 0.5 * Math.atan2(s2, c2) });
    }
  }

  const out: Candidato[] = [];
  const margen = 0.03;
  for (let i = 0; i < pares.length && out.length < 3000; i++) {
    for (let j = i + 1; j < pares.length; j++) {
      const A = pares[i];
      const B = pares[j];
      if (A.a === B.a || A.a === B.b || A.b === B.a || A.b === B.b) continue;
      const marcos = +rectas[A.a].marco + +rectas[A.b].marco + +rectas[B.a].marco + +rectas[B.b].marco;
      if (marcos > 1) continue;
      let ddir = Math.abs(A.dir - B.dir) % Math.PI;
      if (ddir > Math.PI / 2) ddir = Math.PI - ddir;
      if (ddir < Math.PI / 4) continue;
      // Recorrido: A.a → B.b → A.b → B.a (cada esquina es el cruce de dos lados vecinos).
      const lados = [rectas[A.a], rectas[B.b], rectas[A.b], rectas[B.a]];
      const q: Punto[] = [];
      for (let k = 0; k < 4; k++) {
        const c = cruce(lados[(k + 3) % 4].recta, lados[k].recta);
        if (!c || c.x < -margen * w || c.x > (1 + margen) * w || c.y < -margen * h || c.y > (1 + margen) * h) break;
        q.push(c);
      }
      if (q.length < 4) continue;
      // Sentido horario y empezando arriba a la izquierda, con cada lado detrás de su recta.
      let p = q;
      let l = lados;
      if (areaConSigno(q) < 0) {
        p = [q[0], q[3], q[2], q[1]];
        l = [lados[3], lados[2], lados[1], lados[0]];
      }
      const inicio = rotacionOrdenada(p);
      const qo = [0, 1, 2, 3].map((k) => p[(k + inicio) % 4]);
      // La esquina p[k] es el cruce de l[k−1] con l[k], así que el lado de p[k] a p[k+1] está sobre l[k].
      const lo = [0, 1, 2, 3].map((k) => l[(k + inicio) % 4]);
      if (!formaPlausible(qo, w, h)) continue;
      out.push({ q: qo, rectas: lo.map((r) => ({ recta: r.recta, marco: r.marco })) });
    }
  }
  return out;
}

/**
 * Afina cada lado con los puntos de borde que tiene cerca y que miran hacia afuera del lado (mínimos
 * cuadrados totales en dos pasadas), y recalcula las esquinas. Los lados de marco no se mueven.
 */
function refinarConBordes(q: Punto[], lados: Lado[], b: Bordes, w: number, h: number): Punto[] {
  const nuevas = lados.map((lado, k) => {
    if (lado.marco) return lado.recta;
    const a = q[k];
    const c = q[(k + 1) % 4];
    const largo = distancia(a, c);
    if (largo < 8) return lado.recta;
    const ux = (c.x - a.x) / largo;
    const uy = (c.y - a.y) / largo;
    let recta = lado.recta;
    for (const tol of [3, 1.5]) {
      const nx = -recta.dy;
      const ny = recta.dx;
      let cnt = 0;
      let sx = 0;
      let sy = 0;
      let sxx = 0;
      let sxy = 0;
      let syy = 0;
      for (let i = 0; i < b.n; i++) {
        const x = b.xs[i];
        const y = b.ys[i];
        const t = (x - a.x) * ux + (y - a.y) * uy;
        if (t < 0.06 * largo || t > 0.94 * largo) continue;
        const d = (x - recta.px) * nx + (y - recta.py) * ny;
        if (d > tol || d < -tol) continue;
        if (Math.abs(b.nx[i] * nx + b.ny[i] * ny) < 0.92) continue;
        cnt++;
        sx += x;
        sy += y;
        sxx += x * x;
        sxy += x * y;
        syy += y * y;
      }
      if (cnt < 10) break;
      const mx = sx / cnt;
      const my = sy / cnt;
      const ang = 0.5 * Math.atan2(2 * (sxy / cnt - mx * my), sxx / cnt - mx * mx - (syy / cnt - my * my));
      let dx = Math.cos(ang);
      let dy = Math.sin(ang);
      if (dx * recta.dx + dy * recta.dy < 0) {
        dx = -dx;
        dy = -dy;
      }
      if (dx * recta.dx + dy * recta.dy < 0.995) break;
      recta = { px: mx, py: my, dx, dy };
    }
    return recta;
  });
  const out = q.map((p, k) => {
    const c = cruce(nuevas[(k + 3) % 4], nuevas[k]);
    return c && distancia(c, p) < 0.03 * Math.hypot(w, h) ? c : p;
  });
  return out.map((p) => ({ x: Math.min(w, Math.max(0, p.x)), y: Math.min(h, Math.max(0, p.y)) }));
}

// ───────────────────────────── puntaje ─────────────────────────────

interface Medida {
  gris: Uint8Array;
  croma: Uint8Array;
  w: number;
  h: number;
  /** Distancia (en píxeles de trabajo) a la que se mira adentro y afuera de cada lado. */
  d: number;
  /** Salto mínimo de gris y de croma que cuenta como borde. */
  umbralGris: number;
  umbralCroma: number;
}

/** Mide el ruido de la foto (mediana de la diferencia entre puntos a distancia d) y fija los umbrales. */
function prepararPuntaje(gris: Uint8Array, croma: Uint8Array, w: number, h: number): Medida {
  const d = Math.max(2, Math.round(Math.min(w, h) / 90));
  const hg = new Uint32Array(256);
  const hc = new Uint32Array(256);
  let total = 0;
  for (let y = 0; y + d < h; y += 2) {
    for (let x = 0; x + d < w; x += 2) {
      const p = y * w + x;
      hg[Math.abs(gris[p + d] - gris[p])]++;
      hg[Math.abs(gris[p + d * w] - gris[p])]++;
      hc[Math.abs(croma[p + d] - croma[p])]++;
      hc[Math.abs(croma[p + d * w] - croma[p])]++;
      total += 2;
    }
  }
  const mediana = (hist: Uint32Array) => {
    let a = 0;
    let v = 0;
    while (v < 255 && a + hist[v] < total / 2) a += hist[v++];
    return v;
  };
  return { gris, croma, w, h, d, umbralGris: Math.max(6, 3 * mediana(hg)), umbralCroma: Math.max(8, 3 * mediana(hc)) };
}

/**
 * Qué tan firme es el borde de cada lado: se recorre el tramo central del lado y en cada punto se
 * compara lo que hay un poco afuera con lo que hay un poco adentro. Cuenta como borde si el gris o
 * el croma saltan más que el umbral, siempre en el mismo sentido a lo largo de ese lado (el papel
 * puede ser más claro o más oscuro que la mesa, pero no las dos cosas en un mismo borde).
 *
 * Devuelve el promedio de esa fracción en los lados que no son el marco de la foto, o 0 si algún
 * lado casi no tiene borde o si quedan menos de 3 lados de verdad.
 */
function puntuar(q: Punto[], lados: Lado[] | null, m: Medida): number {
  const { w, h } = m;
  const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
  const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
  const marco = [0, 1, 2, 3].map((k) => !!lados?.[k].marco || enElMarco(q[k], q[(k + 1) % 4], w, h));
  let suma = 0;
  let reales = 0;
  let minimo = 1;
  for (let k = 0; k < 4; k++) {
    if (marco[k]) continue;
    const a = q[k];
    const b = q[(k + 1) % 4];
    const largo = distancia(a, b);
    if (largo < 4) return 0;
    const cobertura = coberturaDeTramo(a, b, cx, cy, 0.1 * largo, 0.9 * largo, m);
    // El borde tiene que llegar hasta cada esquina: si no, es un borde de la hoja estirado más allá
    // de su esquina hasta otra recta (una veta de la mesa, la hoja de abajo). Junto a una esquina de
    // verdad se mira un poco antes de la punta, porque la cédula la tiene redondeada; si la hoja se
    // sale del cuadro por el lado vecino, el borde tiene que llegar hasta el marco mismo.
    const punta = Math.max(3 * m.d, 0.06 * largo);
    // Junto al marco es una condición; junto a una esquina de verdad, solo pesa en el puntaje, porque
    // el borde puede perderse cerca de la punta sin que la hoja esté mal (encima de otra hoja blanca).
    const marcoIni = marco[(k + 3) % 4];
    const marcoFin = marco[(k + 1) % 4];
    const ini = marcoIni ? coberturaDeTramo(a, b, cx, cy, 0, punta, m) : coberturaDeTramo(a, b, cx, cy, 0.04 * largo, 0.04 * largo + punta, m);
    const fin = marcoFin ? coberturaDeTramo(a, b, cx, cy, largo - punta, largo, m) : coberturaDeTramo(a, b, cx, cy, 0.96 * largo - punta, 0.96 * largo, m);
    if ((marcoIni && ini < 0.6) || (marcoFin && fin < 0.6)) return 0; // NaN (tramo fuera de la foto) pasa
    if (Number.isNaN(cobertura)) continue;
    const puntas = (Number.isNaN(ini) ? cobertura : ini) + (Number.isNaN(fin) ? cobertura : fin);
    suma += 0.7 * cobertura + 0.15 * puntas;
    reales++;
    minimo = Math.min(minimo, cobertura);
  }
  if (reales < 3 || minimo < 0.4) return 0;
  return suma / reales;
}

/**
 * Fracción del tramo [desde, hasta] del lado a→b (medido desde a) donde hay borde: el gris o el croma
 * saltan más que el umbral entre un punto un poco afuera y otro un poco adentro, siempre en el mismo
 * sentido. (cx, cy) es un punto interior del cuadrilátero, para saber hacia dónde queda afuera.
 */
function coberturaDeTramo(a: Punto, b: Punto, cx: number, cy: number, desde: number, hasta: number, m: Medida): number {
  const { gris, croma, w, h, d, umbralGris: tg, umbralCroma: tc } = m;
  const largo = distancia(a, b);
  const ux = (b.x - a.x) / largo;
  const uy = (b.y - a.y) / largo;
  let nx = -uy;
  let ny = ux;
  if ((cx - a.x) * nx + (cy - a.y) * ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  const N = Math.max(6, Math.min(64, Math.round((hasta - desde) / 3)));
  const cuenta = [0, 0, 0, 0];
  let visibles = 0;
  for (let s = 0; s < N; s++) {
    const t = desde + ((hasta - desde) * (s + 0.5)) / N;
    const px = a.x + ux * t;
    const py = a.y + uy * t;
    const xi = Math.floor(px - nx * d);
    const yi = Math.floor(py - ny * d);
    const xo = Math.floor(px + nx * d);
    const yo = Math.floor(py + ny * d);
    if (xi < 0 || yi < 0 || xo < 0 || yo < 0 || xi >= w || xo >= w || yi >= h || yo >= h) continue;
    visibles++;
    const pi = yi * w + xi;
    const po = yo * w + xo;
    const dg = gris[po] - gris[pi];
    const dc = croma[po] - croma[pi];
    // Cada canal dice +1, −1 o nada. El punto apoya un sentido (gris, croma) si algún canal coincide
    // y ninguno lo contradice: en un mantel de cuadros el borde entre un cuadro rojo y uno blanco
    // cambia de sentido a cada cuadro y no apoya ninguno de forma pareja.
    const sg = dg >= tg ? 1 : dg <= -tg ? -1 : 0;
    const sc = dc >= tc ? 1 : dc <= -tc ? -1 : 0;
    if (sg === 0 && sc === 0) continue;
    if (sg >= 0 && sc >= 0) cuenta[0]++;
    if (sg >= 0 && sc <= 0) cuenta[1]++;
    if (sg <= 0 && sc >= 0) cuenta[2]++;
    if (sg <= 0 && sc <= 0) cuenta[3]++;
  }
  // Lo que cae fuera de la foto no se puede ver: se juzga con lo visible, pero si casi nada se ve
  // (un tramo junto al marco), el tramo no cuenta ni a favor ni en contra.
  if (visibles < 0.3 * N) return NaN;
  return Math.max(cuenta[0], cuenta[1], cuenta[2], cuenta[3]) / Math.max(visibles, 0.5 * N);
}

/** Un lado está en el marco si sus dos puntas quedan pegadas al mismo borde de la foto. */
function enElMarco(a: Punto, b: Punto, w: number, h: number): boolean {
  const e = 1.5;
  return (a.x <= e && b.x <= e) || (a.x >= w - e && b.x >= w - e) || (a.y <= e && b.y <= e) || (a.y >= h - e && b.y >= h - e);
}

/** Esquinas por defecto cuando no se detecta nada: todo el cuadro con un margen del 5 % del lado corto. */
export function esquinasPorDefecto(ancho: number, alto: number): Punto[] {
  const m = Math.round(0.05 * Math.min(ancho, alto));
  return [
    { x: m, y: m },
    { x: ancho - m, y: m },
    { x: ancho - m, y: alto - m },
    { x: m, y: alto - m },
  ];
}

// ───────────────────────────── enderezado ─────────────────────────────

/**
 * Tamaño de salida a partir de las esquinas: promedio de los lados opuestos, reducido (nunca
 * agrandado) para que el lado largo no pase de `maxLado`.
 */
export function tamanoEnderezado(esquinas: Punto[], maxLado: number): { ancho: number; alto: number } {
  validarEsquinas(esquinas);
  if (!(maxLado >= 1)) throw new RangeError(`maxLado inválido: ${maxLado}`);
  const [a, b, c, d] = esquinas;
  const ancho = (distancia(a, b) + distancia(d, c)) / 2;
  const alto = (distancia(a, d) + distancia(b, c)) / 2;
  const tope = Math.floor(maxLado);
  const k = Math.min(1, tope / Math.max(ancho, alto, 1e-9));
  return {
    ancho: Math.max(1, Math.min(tope, Math.round(ancho * k))),
    alto: Math.max(1, Math.min(tope, Math.round(alto * k))),
  };
}

/**
 * Homografía del cuadrado unidad al cuadrilátero (Heckbert): (u, v) → ((a·u + b·v + c) / z, (d·u + e·v + f) / z)
 * con z = g·u + h·v + 1. Las esquinas van en orden sup-izq, sup-der, inf-der, inf-izq.
 */
function homografiaCuadrado(q: Punto[]): number[] {
  const [p0, p1, p2, p3] = q;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const den = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(den) < 1e-9) throw new RangeError('Esquinas degeneradas: tres de ellas están alineadas');
  const g = (sx * dy2 - dx2 * sy) / den;
  const hh = (dx1 * sy - sx * dy1) / den;
  return [p1.x - p0.x + g * p1.x, p3.x - p0.x + hh * p3.x, p0.x, p1.y - p0.y + g * p1.y, p3.y - p0.y + hh * p3.y, p0.y, g, hh];
}

/**
 * Endereza el cuadrilátero `esquinas` a un rectángulo de `ancho`×`alto`: para cada píxel de destino
 * se calcula su punto en la foto con la homografía y se interpola bilinealmente. Salida opaca.
 */
export function enderezar(img: Imagen, esquinas: Punto[], ancho: number, alto: number): ImagenNueva {
  validar(img);
  validarEsquinas(esquinas);
  if (!Number.isInteger(ancho) || !Number.isInteger(alto) || ancho < 1 || alto < 1) {
    throw new RangeError(`Tamaño de salida inválido: ${ancho}×${alto}`);
  }
  const [a, b, c, d, e, f, g, hh] = homografiaCuadrado(esquinas);
  const W = img.width;
  const H = img.height;
  const src = img.data;
  const out = crear(ancho, alto);
  const dst = out.data;
  const maxX = W - 1;
  const maxY = H - 1;
  // A lo largo de una fila los tres términos crecen linealmente: una suma y una división por píxel.
  const du = 1 / ancho;
  const pasoX = a * du;
  const pasoY = d * du;
  const pasoZ = g * du;
  let o = 0;
  for (let j = 0; j < alto; j++) {
    const v = (j + 0.5) / alto;
    const u0 = 0.5 * du;
    let X = a * u0 + b * v + c;
    let Y = d * u0 + e * v + f;
    let Z = g * u0 + hh * v + 1;
    for (let i = 0; i < ancho; i++, X += pasoX, Y += pasoY, Z += pasoZ, o += 4) {
      // Centro del píxel de la fuente en (x + 0.5, y + 0.5): se resta medio píxel para interpolar.
      let sx = X / Z - 0.5;
      let sy = Y / Z - 0.5;
      if (sx < 0) sx = 0;
      else if (sx > maxX) sx = maxX;
      if (sy < 0) sy = 0;
      else if (sy > maxY) sy = maxY;
      const x0 = sx | 0;
      const y0 = sy | 0;
      const tx = sx - x0;
      const ty = sy - y0;
      const x1 = x0 < maxX ? x0 + 1 : x0;
      const y1 = y0 < maxY ? y0 + 1 : y0;
      const p00 = (y0 * W + x0) * 4;
      const p10 = (y0 * W + x1) * 4;
      const p01 = (y1 * W + x0) * 4;
      const p11 = (y1 * W + x1) * 4;
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;
      dst[o] = src[p00] * w00 + src[p10] * w10 + src[p01] * w01 + src[p11] * w11;
      dst[o + 1] = src[p00 + 1] * w00 + src[p10 + 1] * w10 + src[p01 + 1] * w01 + src[p11 + 1] * w11;
      dst[o + 2] = src[p00 + 2] * w00 + src[p10 + 2] * w10 + src[p01 + 2] * w01 + src[p11 + 2] * w11;
      dst[o + 3] = 255;
    }
  }
  return out;
}

// ───────────────────────────── filtros ─────────────────────────────

/**
 * Aplica un filtro de aspecto y devuelve una imagen nueva.
 * - 'original': copia.
 * - 'documento': papel blanco y tinta más oscura, conservando el color (divide por el fondo estimado por zonas).
 * - 'gris': igual que 'documento' pero en escala de grises.
 * - 'bn': umbral adaptativo (media local) a blanco y negro puros, pensado para texto.
 */
export function aplicarFiltro(img: Imagen, filtro: Filtro): ImagenNueva {
  validar(img);
  const w = img.width;
  const h = img.height;
  switch (filtro) {
    case 'original':
      return { width: w, height: h, data: img.data.slice(0, w * h * 4) };
    case 'documento': {
      const out = crear(w, h);
      for (let canal = 0; canal < 3; canal++) normalizarFondo(img.data, canal, 4, w, h, out.data, canal, 4);
      opacar(out.data);
      return out;
    }
    case 'gris': {
      const out = crear(w, h);
      normalizarFondo(luminancia(img), 0, 1, w, h, out.data, 0, 4);
      const d = out.data;
      for (let i = 0; i < d.length; i += 4) {
        d[i + 1] = d[i + 2] = d[i];
        d[i + 3] = 255;
      }
      return out;
    }
    case 'bn':
      return blancoYNegro(img);
    default:
      throw new RangeError(`Filtro desconocido: ${String(filtro)}`);
  }
}

function opacar(d: Uint8ClampedArray): void {
  for (let i = 3; i < d.length; i += 4) d[i] = 255;
}

/** Escala de la tabla de cocientes: cociente 1.0 (igual al fondo) = índice 1024. */
const UNIDAD = 1024;
let curvaDocumento: Uint8Array | null = null;

/**
 * Curva suave para el cociente píxel/fondo: lo que esté por encima del 90 % del fondo queda blanco
 * (el papel, aunque tenga grano), por debajo del 6 % queda negro, y en medio una potencia 1.35
 * oscurece la tinta sin quemar los grises ni los colores.
 */
function curva(): Uint8Array {
  if (!curvaDocumento) {
    curvaDocumento = new Uint8Array(2 * UNIDAD);
    for (let k = 0; k < curvaDocumento.length; k++) {
      const r = k / UNIDAD;
      const v = Math.min(1, Math.max(0, (r - 0.06) / (0.9 - 0.06)));
      curvaDocumento[k] = Math.round(255 * Math.pow(v, 1.35));
    }
  }
  return curvaDocumento;
}

/**
 * Normaliza un canal dividiéndolo por el fondo (el papel) estimado por zonas:
 * 1. percentil 90 de cada bloque (el papel aunque haya texto encima);
 * 2. los bloques mucho más oscuros que la mediana de sus vecinos (titulares, fotos) toman esa mediana;
 * 3. un suavizado 3×3 y una interpolación bilineal entre centros de bloque;
 * 4. cociente píxel/fondo → curva de contraste.
 * Lee `src[off + p·paso]` y escribe `dst[dOff + p·dPaso]`, así sirve para RGBA intercalado o un plano.
 */
function normalizarFondo(
  src: ArrayLike<number>,
  off: number,
  paso: number,
  w: number,
  h: number,
  dst: Uint8ClampedArray,
  dOff: number,
  dPaso: number,
): void {
  const tam = Math.max(8, Math.round(Math.max(w, h) / 24));
  const gx = Math.max(1, Math.round(w / tam));
  const gy = Math.max(1, Math.round(h / tam));
  const fondo = new Float32Array(gx * gy);
  const hist = new Uint32Array(256);

  for (let by = 0; by < gy; by++) {
    const y0 = Math.floor((by * h) / gy);
    const y1 = Math.floor(((by + 1) * h) / gy);
    for (let bx = 0; bx < gx; bx++) {
      const x0 = Math.floor((bx * w) / gx);
      const x1 = Math.floor(((bx + 1) * w) / gx);
      const s = x1 - x0 >= 24 && y1 - y0 >= 24 ? 2 : 1;
      hist.fill(0);
      let n = 0;
      for (let y = y0; y < y1; y += s) {
        let i = (y * w + x0) * paso + off;
        for (let x = x0; x < x1; x += s, i += s * paso) {
          hist[src[i]]++;
          n++;
        }
      }
      const objetivo = n * 0.1;
      let acum = 0;
      let v = 255;
      for (; v > 0; v--) {
        acum += hist[v];
        if (acum >= objetivo) break;
      }
      fondo[by * gx + bx] = v;
    }
  }
  repararFondo(fondo, gx, gy);

  // Piso del fondo: evita amplificar el ruido en zonas casi negras.
  const ordenado = Float32Array.from(fondo).sort();
  const minimo = Math.max(8, 0.2 * ordenado[Math.floor(0.9 * (ordenado.length - 1))]);

  // Pesos de interpolación por columna (se calculan una sola vez).
  const i0 = new Int32Array(w);
  const i1 = new Int32Array(w);
  const pw = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const t = ((x + 0.5) * gx) / w - 0.5;
    if (t <= 0) {
      i0[x] = i1[x] = 0;
    } else if (t >= gx - 1) {
      i0[x] = i1[x] = gx - 1;
    } else {
      i0[x] = Math.floor(t);
      i1[x] = i0[x] + 1;
      pw[x] = t - i0[x];
    }
  }
  const fila = new Float32Array(gx);
  const tabla = curva();
  const ultimo = tabla.length - 1;
  for (let y = 0; y < h; y++) {
    const t = ((y + 0.5) * gy) / h - 0.5;
    let j0: number;
    let j1: number;
    let py = 0;
    if (t <= 0) j0 = j1 = 0;
    else if (t >= gy - 1) j0 = j1 = gy - 1;
    else {
      j0 = Math.floor(t);
      j1 = j0 + 1;
      py = t - j0;
    }
    for (let bx = 0; bx < gx; bx++) fila[bx] = fondo[j0 * gx + bx] * (1 - py) + fondo[j1 * gx + bx] * py;
    let i = y * w * paso + off;
    let o = y * w * dPaso + dOff;
    for (let x = 0; x < w; x++, i += paso, o += dPaso) {
      let f = fila[i0[x]] * (1 - pw[x]) + fila[i1[x]] * pw[x];
      if (f < minimo) f = minimo;
      let k = ((src[i] * UNIDAD) / f) | 0;
      if (k > ultimo) k = ultimo;
      dst[o] = tabla[k];
    }
  }
}

/** Corrige bloques demasiado oscuros (mediana de la vecindad 3×3, dos pasadas) y suaviza la rejilla. */
function repararFondo(f: Float32Array, gx: number, gy: number): void {
  const copia = new Float32Array(f.length);
  const vecinos = new Float32Array(9);
  for (let pasada = 0; pasada < 2; pasada++) {
    copia.set(f);
    for (let by = 0; by < gy; by++) {
      for (let bx = 0; bx < gx; bx++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = by + dy;
          if (yy < 0 || yy >= gy) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = bx + dx;
            if (xx < 0 || xx >= gx) continue;
            // Inserción ordenada: son a lo sumo 9 valores.
            const v = copia[yy * gx + xx];
            let k = n++;
            while (k > 0 && vecinos[k - 1] > v) {
              vecinos[k] = vecinos[k - 1];
              k--;
            }
            vecinos[k] = v;
          }
        }
        const mediana = vecinos[n >> 1];
        const k = by * gx + bx;
        if (copia[k] < 0.75 * mediana) f[k] = mediana;
      }
    }
  }
  copia.set(f);
  for (let by = 0; by < gy; by++) {
    for (let bx = 0; bx < gx; bx++) {
      let s = 0;
      let n = 0;
      for (let yy = Math.max(0, by - 1); yy <= Math.min(gy - 1, by + 1); yy++) {
        for (let xx = Math.max(0, bx - 1); xx <= Math.min(gx - 1, bx + 1); xx++) {
          s += copia[yy * gx + xx];
          n++;
        }
      }
      f[by * gx + bx] = s / n;
    }
  }
}

/**
 * Blanco y negro con umbral adaptativo (Bradley): negro si el píxel queda un 15 % por debajo de la
 * media de su ventana (y al menos 8 niveles, para no convertir en ruido las zonas oscuras parejas).
 * La media se lleva con sumas deslizantes por columna y por fila: O(n) y sin tabla integral de 4 u 8 bytes por píxel.
 */
function blancoYNegro(img: Imagen): ImagenNueva {
  const w = img.width;
  const h = img.height;
  const lum = luminancia(img);
  const r = Math.max(4, Math.round(Math.max(w, h) / 40));
  const col = new Uint32Array(w);
  for (let y = 0; y <= Math.min(r, h - 1); y++) {
    const base = y * w;
    for (let x = 0; x < w; x++) col[x] += lum[base + x];
  }
  const out = crear(w, h);
  const d = out.data;
  for (let y = 0; y < h; y++) {
    const filas = Math.min(y + r, h - 1) - Math.max(y - r, 0) + 1;
    const base = y * w;
    let s = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) s += col[x];
    for (let x = 0, o = base * 4; x < w; x++, o += 4) {
      const n = filas * (Math.min(x + r, w - 1) - Math.max(x - r, 0) + 1);
      const v = lum[base + x] * n;
      const valor = v * 100 < s * 85 && s - v > 8 * n ? 0 : 255;
      d[o] = d[o + 1] = d[o + 2] = valor;
      d[o + 3] = 255;
      if (x + r + 1 < w) s += col[x + r + 1];
      if (x - r >= 0) s -= col[x - r];
    }
    if (y + r + 1 < h) {
      const sumar = (y + r + 1) * w;
      for (let x = 0; x < w; x++) col[x] += lum[sumar + x];
    }
    if (y - r >= 0) {
      const restar = (y - r) * w;
      for (let x = 0; x < w; x++) col[x] -= lum[restar + x];
    }
  }
  return out;
}

// ───────────────────────────── rotación ─────────────────────────────

/** Gira la imagen en pasos de 90° en sentido horario. Copia 4 bytes por píxel de una vez. */
export function rotar(img: Imagen, grados: 0 | 90 | 180 | 270): ImagenNueva {
  validar(img);
  const w = img.width;
  const h = img.height;
  const n = w * h;
  if (grados === 0) return { width: w, height: h, data: img.data.slice(0, n * 4) };
  if (grados !== 90 && grados !== 180 && grados !== 270) throw new RangeError(`Giro no soportado: ${String(grados)}`);
  const datos = img.data.byteOffset % 4 === 0 ? img.data : img.data.slice(0, n * 4);
  const src = new Uint32Array(datos.buffer, datos.byteOffset, n);
  const out = grados === 180 ? crear(w, h) : crear(h, w);
  const dst = new Uint32Array(out.data.buffer);
  if (grados === 180) {
    for (let p = 0; p < n; p++) dst[n - 1 - p] = src[p];
  } else if (grados === 90) {
    // (x, y) → (h − 1 − y, x) en una imagen de ancho h.
    for (let y = 0, p = 0; y < h; y++) {
      const columna = h - 1 - y;
      for (let x = 0; x < w; x++, p++) dst[x * h + columna] = src[p];
    }
  } else {
    // 270°: (x, y) → (y, w − 1 − x).
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) dst[(w - 1 - x) * h + y] = src[p];
    }
  }
  return out;
}

/**
 * Cuánto girar (en sentido horario) una foto que la cámara entregó acostada para que quede como
 * `cuadro`, el cuadro del video que se ve de pie. No se adivina por el modelo del celular: se
 * comparan las dos opciones con el cuadro en una cuadrícula de grises y gana la que más se parece.
 * Sirve aunque la foto abarque un poco más o menos que el video.
 */
export function giroQueCoincide(foto: Imagen, cuadro: Imagen): 90 | 270 {
  validar(foto);
  validar(cuadro);
  const N = 24;
  const ref = cuadricula(cuadro, N);
  const g = cuadricula(foto, N);
  // Con 90° horario, la celda (i, j) del resultado viene de la fila N−1−i, columna j del original;
  // con 270°, de la fila i, columna N−1−j.
  const a90 = new Float32Array(N * N);
  const a270 = new Float32Array(N * N);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      a90[j * N + i] = g[(N - 1 - i) * N + j];
      a270[j * N + i] = g[i * N + (N - 1 - j)];
    }
  }
  return correlacion(a90, ref) >= correlacion(a270, ref) ? 90 : 270;
}

/** Promedio de gris en una cuadrícula de n × n celdas (con un paso para no leer todos los píxeles). */
function cuadricula(img: Imagen, n: number): Float32Array {
  const { width: w, height: h, data } = img;
  const suma = new Float32Array(n * n);
  const cuenta = new Uint32Array(n * n);
  const paso = Math.max(1, Math.floor(Math.min(w, h) / (n * 8)));
  for (let y = 0; y < h; y += paso) {
    const fila = Math.min(n - 1, Math.floor((y * n) / h)) * n;
    for (let x = 0; x < w; x += paso) {
      const i = (y * w + x) * 4;
      const k = fila + Math.min(n - 1, Math.floor((x * n) / w));
      suma[k] += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      cuenta[k]++;
    }
  }
  for (let k = 0; k < suma.length; k++) suma[k] /= Math.max(1, cuenta[k]);
  return suma;
}

function correlacion(a: Float32Array, b: Float32Array): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let k = 0; k < n; k++) {
    ma += a[k];
    mb += b[k];
  }
  ma /= n;
  mb /= n;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let k = 0; k < n; k++) {
    const da = a[k] - ma;
    const db = b[k] - mb;
    ab += da * db;
    aa += da * da;
    bb += db * db;
  }
  return ab / Math.sqrt(aa * bb || 1);
}
