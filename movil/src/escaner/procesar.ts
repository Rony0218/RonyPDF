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
 * Busca las 4 esquinas del documento (papel claro sobre un fondo más oscuro).
 *
 * Pasos: copia reducida en gris → desenfoque → umbral de Otsu → cierre y apertura morfológicos →
 * componentes claros, del más grande al más chico → relleno de agujeros (texto, fotos) → se descarta
 * lo que va pegado al borde del cuadro → envolvente convexa reducida a 4 vértices → rectas ajustadas
 * a cada borde real (ignorando las puntas, que el desenfoque y la morfología redondean) → esquinas =
 * cruces de esas rectas → controles de forma. Si nada sirve, se repite con un segundo umbral de
 * Otsu dentro de la parte clara (mesa clara con un objeto negro en la foto).
 *
 * Devuelve las esquinas en píxeles de la imagen original, en orden sup-izq, sup-der, inf-der, inf-izq,
 * o `null` si no hay un documento plausible. Una esquina que cae fuera de la foto se recorta al borde.
 */
export function detectarEsquinas(img: Imagen): Punto[] | null {
  validar(img);
  const red = reducirAGris(img, LADO_TRABAJO);
  const { w, h } = red;
  if (w < 16 || h < 16) return null;

  // Desenfoque fuerte: el texto se vuelve una mancha gris y el papel queda como una sola región.
  const radio = Math.max(1, Math.round(Math.min(w, h) / 180));
  const gris = desenfocar(desenfocar(red.gris, w, h, radio), w, h, radio);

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
  if (umbrales.length === 0) return null;

  const n = w * h;
  const b: Buffers = {
    mascara: new Uint8Array(n),
    region: new Uint8Array(n),
    aux: new Uint8Array(n),
    cuenta: new Uint16Array(w),
    etiquetas: new Int32Array(n),
    pila: new Int32Array(n),
  };
  for (const umbral of umbrales) {
    const q = buscarDocumento(gris, w, h, umbral, b);
    if (q) {
      const W = img.width;
      const H = img.height;
      return q.map((p) => ({
        x: Math.min(W, Math.max(0, p.x * red.fx)),
        y: Math.min(H, Math.max(0, p.y * red.fy)),
      }));
    }
  }
  return null;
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
  const cuenta = new Uint32Array(w * h);
  const salto = 4 * paso;
  for (let y = 0; y < H; y += paso) {
    const fila = Math.min(h - 1, Math.floor(y / fy)) * w;
    let i = y * W * 4;
    for (let k = 0; k < nx; k++, i += salto) {
      const o = fila + mapaX[k];
      suma[o] += d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29;
      cuenta[o]++;
    }
  }
  const gris = new Uint8Array(w * h);
  for (let o = 0; o < w * h; o++) {
    gris[o] = cuenta[o] ? Math.round(suma[o] / (cuenta[o] * 256)) : 0;
  }
  return { w, h, fx, fy, gris };
}

/** Desenfoque de caja separable de radio `r` con bordes replicados. */
function desenfocar(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const ventana = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const base = y * w;
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[base + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[base + x] = (s / ventana + 0.5) | 0;
      s += src[base + Math.min(w - 1, x + r + 1)] - src[base + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = (s / ventana + 0.5) | 0;
      s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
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

/** Intenta encontrar el documento con un umbral dado. Devuelve el cuadrilátero en coordenadas de trabajo. */
function buscarDocumento(gris: Uint8Array, w: number, h: number, umbral: number, b: Buffers): Punto[] | null {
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
  for (const c of candidatos.slice(0, 4)) {
    const q = evaluarRegion(c.id, w, h, b);
    if (q) return q;
  }
  return null;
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

function cruce(r1: Recta, r2: Recta): Punto | null {
  const den = r1.dx * r2.dy - r1.dy * r2.dx;
  if (Math.abs(den) < 0.2) return null; // casi paralelas: el cruce no es fiable
  const t = ((r2.px - r1.px) * r2.dy - (r2.py - r1.py) * r2.dx) / den;
  return { x: r1.px + t * r1.dx, y: r1.py + t * r1.dy };
}

/**
 * Ordena el cuadrilátero como sup-izq, sup-der, inf-der, inf-izq: sentido horario en pantalla y,
 * de los 4 arranques posibles, el que mejor apunta cada esquina hacia su diagonal.
 */
function ordenar(q: Punto[]): Punto[] {
  const p = areaConSigno(q) < 0 ? [q[0], q[3], q[2], q[1]] : q.slice();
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
  return [0, 1, 2, 3].map((i) => p[(i + inicio) % 4]);
}

/** Convexo, ángulos razonables, lados no diminutos, área suficiente y que la región lo llene. */
function esPlausible(q: Punto[], w: number, h: number, areaRegion: number): boolean {
  const area = areaConSigno(q);
  if (area < AREA_MINIMA * w * h) return false;
  const relleno = areaRegion / area;
  if (relleno < 0.8 || relleno > 1.15) return false;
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
