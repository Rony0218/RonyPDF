// Escanear con la cámara: detección del documento en vivo, captura (automática o con el botón),
// revisión con filtros, recorte a mano y guardado como PDF.  Modo cédula: frente y respaldo a
// tamaño real en una hoja.
import { alMostrar, atras, ir, mostrarListo } from '../app';
import { detectarAparte, prepararDetector } from '../escaner/detector';
import {
  aplicarFiltro, enderezar, giroQueCoincide, rotar, tamanoEnderezado,
  type Filtro, type Imagen, type ImagenNueva, type Punto,
} from '../escaner/procesar';
import { lienzoAJpeg } from '../fotos';
import { motor } from '../motor/cliente';
import { $, $$, avisar, conProgreso, crear, elegirArchivos, fechaCorta, limpiarNombre, mostrarError, paginasTxt, segmentado } from '../util';

type Modo = 'documento' | 'cedula' | 'recibo';

interface Hoja {
  /** foto completa (JPEG) */
  foto: Blob;
  /** copia pequeña para vistas previas y recorte */
  chica: Imagen;
  /** esquinas en fracciones (0–1) del ancho y alto de la foto */
  esquinas: Punto[];
  giro: 0 | 90 | 180 | 270;
  vista?: HTMLCanvasElement;
}

const LADO_FOTO = 2600;
const LADO_CHICA = 900;
const LADO_SALIDA = 2200;
const CEDULA: [number, number] = [1012, 638];

let modo: Modo = 'documento';
let hojas: Hoja[] = [];
let actual = 0;
let filtro: Filtro = 'documento';
let stream: MediaStream | null = null;
let ciclo = 0;
let ultimas: Punto[] | null = null;
let quietas = 0;
/** Cuadros seguidos sin encontrar la hoja (para dar un consejo si pasa mucho rato). */
let perdidas = 0;
let capturando = false;
let auto = true;

// ---------------------------------------------------------------------------
// Imágenes
// ---------------------------------------------------------------------------

function aImagen(fuente: CanvasImageSource, w: number, h: number, ladoMax: number): Imagen {
  const e = Math.min(1, ladoMax / Math.max(w, h));
  const c = crear('canvas', { width: Math.max(1, Math.round(w * e)), height: Math.max(1, Math.round(h * e)) });
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(fuente, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  return { width: d.width, height: d.height, data: d.data };
}

function aLienzo(img: Imagen | ImagenNueva): HTMLCanvasElement {
  const c = crear('canvas', { width: img.width, height: img.height });
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}

const aFraccion = (ps: Punto[], w: number, h: number) => ps.map((p) => ({ x: p.x / w, y: p.y / h }));
const aPixeles = (ps: Punto[], w: number, h: number) => ps.map((p) => ({ x: p.x * w, y: p.y * h }));
const todaLaFoto = (): Punto[] => [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

const esTodaLaFoto = (ps: Punto[]) => ps.every((p) => (p.x === 0 || p.x === 1) && (p.y === 0 || p.y === 1));

/** Corre las esquinas un poco hacia adentro para que no se cuele un hilo de la mesa en los bordes. */
function haciaAdentro(ps: Punto[], cuanto = 0.012): Punto[] {
  const cx = ps.reduce((s, p) => s + p.x, 0) / ps.length;
  const cy = ps.reduce((s, p) => s + p.y, 0) / ps.length;
  return ps.map((p) => ({ x: p.x + (cx - p.x) * cuanto, y: p.y + (cy - p.y) * cuanto }));
}

/** Endereza, aplica el filtro y gira.  `ladoMax` limita el tamaño de salida. */
function procesar(img: Imagen, h: Hoja, ladoMax: number): ImagenNueva {
  const esq = aPixeles(esTodaLaFoto(h.esquinas) ? h.esquinas : haciaAdentro(h.esquinas), img.width, img.height);
  let { ancho, alto } = tamanoEnderezado(esq, ladoMax);
  if (modo === 'cedula') {
    const e = ladoMax / LADO_SALIDA;
    [ancho, alto] = ancho >= alto ? [CEDULA[0] * e, CEDULA[1] * e] : [CEDULA[1] * e, CEDULA[0] * e];
    ancho = Math.max(1, Math.round(ancho));
    alto = Math.max(1, Math.round(alto));
  }
  let r = enderezar(img, esq, ancho, alto);
  r = aplicarFiltro(r, filtro);
  if (modo === 'cedula') puntasRedondas(r);
  if (h.giro) r = rotar(r, h.giro);
  return r;
}

/**
 * La cédula tiene las puntas redondeadas (3,18 mm en 85,6 mm de ancho): lo que queda por fuera de esa
 * curva es mesa, y se pinta de blanco para que no salgan puntos oscuros en las esquinas.
 */
function puntasRedondas(img: ImagenNueva): void {
  const { width: w, height: h, data } = img;
  const r = Math.max(w, h) * (3.18 / 85.6);
  const ri = Math.ceil(r);
  for (let y = 0; y < Math.min(ri, h); y++) {
    for (let x = 0; x < Math.min(ri, w); x++) {
      const dx = r - x - 0.5;
      const dy = r - y - 0.5;
      if (dx * dx + dy * dy <= r * r) continue;
      for (const [px, py] of [[x, y], [w - 1 - x, y], [x, h - 1 - y], [w - 1 - x, h - 1 - y]]) {
        const i = (py * w + px) * 4;
        data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 255;
      }
    }
  }
}

async function decodificar(b: Blob, ladoMax: number): Promise<Imagen> {
  const bmp = await createImageBitmap(b, { imageOrientation: 'from-image' });
  const img = aImagen(bmp, bmp.width, bmp.height, ladoMax);
  bmp.close();
  return img;
}

async function nuevaHoja(fuente: Imagen): Promise<Hoja> {
  const c = aLienzo(fuente);
  const foto = new Blob([(await lienzoAJpeg(c, 0.92)) as BlobPart], { type: 'image/jpeg' });
  const chica = aImagen(c, c.width, c.height, LADO_CHICA);
  const det = await detectarAparte({ width: chica.width, height: chica.height, data: new Uint8ClampedArray(chica.data) });
  return { foto, chica, esquinas: det ? aFraccion(det, chica.width, chica.height) : todaLaFoto(), giro: 0 };
}

// ---------------------------------------------------------------------------
// Cámara
// ---------------------------------------------------------------------------

const video = () => $<HTMLVideoElement>('#video');

async function encender(): Promise<void> {
  $('#cam-error').hidden = true;
  if (!navigator.mediaDevices?.getUserMedia) {
    fallaCamara('Este navegador no deja usar la cámara. Puedes escanear desde fotos de la galería.');
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
  } catch (e) {
    const nombre = (e as Error).name;
    fallaCamara(nombre === 'NotAllowedError'
      ? 'RonyPDF no tiene permiso para usar la cámara. Dale permiso en los ajustes del navegador, o escanea desde fotos de la galería.'
      : 'No se pudo abrir la cámara. Puedes escanear desde fotos de la galería.');
    return;
  }
  if (estadoPantalla() !== 'escanear') {
    apagar();
    return;
  }
  const v = video();
  v.srcObject = stream;
  await v.play().catch(() => {});
  const pista = stream.getVideoTracks()[0];
  const cap = (pista.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
  $('#cam-flash').hidden = !cap.torch;
  $('#cam-flash-hueco').hidden = !!cap.torch;
  ultimas = null;
  quietas = 0;
  void buscarDocumento(++ciclo);
}

function apagar(): void {
  ciclo++;
  for (const t of stream?.getTracks() ?? []) t.stop();
  stream = null;
  const v = video();
  v.srcObject = null;
  $('#cam-flash').setAttribute('aria-pressed', 'false');
}

function fallaCamara(texto: string): void {
  $('#cam-error-txt').textContent = texto;
  $('#cam-error').hidden = false;
  $('#cam-etq').hidden = true;
}

let pantallaActual = '';
const estadoPantalla = () => pantallaActual;

/** Posición del video en pantalla (object-fit: cover). */
function encuadre() {
  const v = video();
  const cont = $('#visor-cam');
  const cw = cont.clientWidth;
  const ch = cont.clientHeight;
  const vw = v.videoWidth || 1;
  const vh = v.videoHeight || 1;
  const e = Math.max(cw / vw, ch / vh);
  return { cw, ch, e, dx: (cw - vw * e) / 2, dy: (ch - vh * e) / 2 };
}

function dibujarContorno(ps: Punto[] | null, w: number, h: number): void {
  const svg = $<SVGSVGElement & HTMLElement>('#contorno');
  const pol = svg.querySelector('polygon')!;
  const { cw, ch, e, dx, dy } = encuadre();
  svg.setAttribute('viewBox', `0 0 ${cw} ${ch}`);
  if (!ps) {
    pol.setAttribute('points', '');
    return;
  }
  const v = video();
  const k = v.videoWidth / w;
  pol.setAttribute('points', ps.map((p) => `${p.x * k * e + dx},${p.y * (v.videoHeight / h) * e + dy}`).join(' '));
  void k;
}

/**
 * Busca la hoja en el video unas cinco veces por segundo, en el hilo aparte: mientras tanto la
 * vista de la cámara sigue fluida. Si la hoja se queda quieta unos cuadros seguidos, toma la foto.
 */
async function buscarDocumento(yo: number): Promise<void> {
  if (yo !== ciclo) return;
  const v = video();
  const t0 = performance.now();
  if (v.readyState >= 2 && v.videoWidth && !capturando) {
    const img = aImagen(v, v.videoWidth, v.videoHeight, 480);
    const { width: w, height: h } = img;
    const ps = await detectarAparte(img);
    if (yo !== ciclo) return;
    if (!capturando) mostrarDeteccion(ps, w, h);
  }
  // espera lo que falte para ~200 ms entre búsquedas, y nunca menos de 60 ms
  setTimeout(() => void buscarDocumento(yo), Math.max(60, 200 - (performance.now() - t0)));
}

function mostrarDeteccion(ps: Punto[] | null, w: number, h: number): void {
  dibujarContorno(ps, w, h);
  const etq = $('#cam-etq');
  etq.hidden = false;
  if (ps) {
    perdidas = 0;
    const diag = Math.hypot(w, h);
    const mov = ultimas ? Math.max(...ps.map((p, i) => Math.hypot(p.x - ultimas![i].x, p.y - ultimas![i].y))) : Infinity;
    quietas = mov < diag * 0.015 ? quietas + 1 : 0;
    ultimas = ps;
    etq.classList.remove('sin');
    etq.textContent = auto ? (quietas >= 2 ? 'No te muevas…' : 'Documento detectado') : 'Documento detectado';
    $('#contorno').classList.toggle('quieto', quietas >= 2);
    if (auto && quietas >= 5) {
      quietas = 0;
      void capturar();
    }
  } else {
    ultimas = null;
    quietas = 0;
    perdidas++;
    etq.classList.add('sin');
    // Después de unos 3 segundos sin verla, un consejo; el botón de la foto sigue sirviendo.
    etq.textContent = perdidas > 15
      ? 'Que se vean las 4 esquinas. O toma la foto y ajústalas después.'
      : modo === 'cedula' ? 'Buscando la cédula…' : 'Buscando el documento…';
  }
}

async function fotoCompleta(): Promise<Imagen> {
  const v = video();
  const vertical = v.videoHeight > v.videoWidth;
  const pista = stream?.getVideoTracks()[0];
  const IC = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => { takePhoto(): Promise<Blob> } }).ImageCapture;
  if (pista && IC) {
    try {
      const blob = await Promise.race([
        new IC(pista).takePhoto(),
        new Promise<never>((_, mal) => setTimeout(() => mal(new Error('lento')), 3500)),
      ]);
      let img = await decodificar(blob, LADO_FOTO);
      // Algunas cámaras entregan la foto acostada aunque el visor esté de pie. Hacia qué lado
      // girarla depende del celular: se compara con lo que muestra el video en este momento.
      if (vertical !== img.height > img.width) {
        img = rotar(img, giroQueCoincide(img, aImagen(v, v.videoWidth, v.videoHeight, 160)));
      }
      return img;
    } catch {
      // se usa el cuadro del video
    }
  }
  return aImagen(v, v.videoWidth, v.videoHeight, LADO_FOTO);
}

async function capturar(): Promise<void> {
  if (capturando || !stream) return;
  if (modo === 'cedula' && hojas.length >= 2) return;
  capturando = true;
  const d = $('#destello');
  d.classList.remove('on');
  void d.offsetWidth;
  d.classList.add('on');
  navigator.vibrate?.(30);
  try {
    const img = await fotoCompleta();
    const hoja = await nuevaHoja(img);
    hojas.push(hoja);
    actual = hojas.length - 1;
    pintarPila();
    if (esTodaLaFoto(hoja.esquinas)) avisar('No encontré los bordes de esta hoja. En «Revisar» puedes marcarlos con «Recortar».', 4500);
    if (modo === 'cedula') {
      if (hojas.length === 1) avisar('Listo el frente. Ahora voltea la cédula y toma el respaldo.', 4000);
      else {
        capturando = false;
        ir('revisar');
        return;
      }
    }
  } catch (e) {
    mostrarError(e);
  }
  // espera un momento para no tomar la misma hoja dos veces
  setTimeout(() => {
    capturando = false;
    ultimas = null;
    quietas = -6;
  }, 900);
}

function pintarPila(): void {
  const pila = $('#pila-mini');
  pila.classList.toggle('vacia', !hojas.length);
  $('#cam-cuenta').textContent = String(hojas.length);
  const listo = $<HTMLButtonElement>('#btn-listo-cam');
  listo.disabled = !hojas.length;
  const ultima = hojas[hojas.length - 1];
  if (ultima) {
    const c = $<HTMLCanvasElement>('.mini-foto', pila);
    const r = procesar(ultima.chica, ultima, 160);
    c.width = r.width;
    c.height = r.height;
    c.getContext('2d')!.putImageData(new ImageData(r.data, r.width, r.height), 0, 0);
  }
  if (modo === 'cedula') {
    $('#cam-etq').hidden = false;
    listo.textContent = hojas.length === 1 ? 'Solo frente' : 'Listo';
  } else listo.textContent = 'Listo';
}

// ---------------------------------------------------------------------------
// Revisar
// ---------------------------------------------------------------------------

function pintarRevision(): void {
  const h = hojas[actual];
  if (!h) return;
  h.vista ??= aLienzo(procesar(h.chica, h, LADO_CHICA));
  const lienzo = $<HTMLCanvasElement>('#rev-lienzo');
  lienzo.width = h.vista.width;
  lienzo.height = h.vista.height;
  lienzo.getContext('2d')!.drawImage(h.vista, 0, 0);
  const tiras = $('#tiras');
  tiras.replaceChildren();
  hojas.forEach((x, i) => {
    x.vista ??= aLienzo(procesar(x.chica, x, LADO_CHICA));
    const mini = crear('canvas', { width: 54, height: 70 });
    const ctx = mini.getContext('2d')!;
    const e = Math.min(54 / x.vista.width, 70 / x.vista.height);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 54, 70);
    ctx.drawImage(x.vista, (54 - x.vista.width * e) / 2, (70 - x.vista.height * e) / 2, x.vista.width * e, x.vista.height * e);
    const etq = modo === 'cedula' ? (i === 0 ? 'Frente' : 'Respaldo') : String(i + 1);
    const b = crear('button', { class: 'tira' }, mini, etq);
    if (i === actual) b.setAttribute('aria-current', 'true');
    b.addEventListener('click', () => {
      actual = i;
      pintarRevision();
    });
    tiras.append(b);
  });
  if (modo !== 'cedula' || hojas.length < 2) {
    const mas = crear('button', { class: 'tira mas', ariaLabel: 'Tomar otra foto' }, crear('span', { class: 'caja', textContent: '+' }), modo === 'cedula' ? 'Respaldo' : 'Otra');
    mas.addEventListener('click', () => atras());
    tiras.append(mas);
  }
  $('#rev-sub').textContent = modo === 'cedula' ? 'Cédula' : paginasTxt(hojas.length);
  $('#rev-resumen').innerHTML = modo === 'cedula'
    ? `<b>${hojas.length === 2 ? 'Frente y respaldo' : 'Solo el frente'}</b> · hoja carta, tamaño real`
    : `<b>${paginasTxt(hojas.length)}</b>`;
  $<HTMLButtonElement>('#rev-borrar').disabled = !hojas.length;
}

function invalidar(h?: Hoja): void {
  for (const x of h ? [h] : hojas) x.vista = undefined;
}

async function guardarEscaneo(): Promise<void> {
  if (!hojas.length) return;
  const nombre = `${limpiarNombre($<HTMLInputElement>('#rev-nombre').value, 'Escaneo')}.pdf`;
  const bytes = await conProgreso('Armando el PDF…', async () => {
    const jpegs: Uint8Array[] = [];
    for (const h of hojas) {
      const img = await decodificar(h.foto, LADO_FOTO);
      let r = procesar(img, h, modo === 'cedula' ? LADO_SALIDA : LADO_SALIDA);
      if (modo === 'cedula' && r.height > r.width) r = rotar(r, 90);
      jpegs.push(await lienzoAJpeg(aLienzo(r), filtro === 'bn' ? 0.9 : 0.85));
    }
    if (modo === 'cedula') return motor.cedulaAPdf(jpegs[0], jpegs[1] ?? null);
    return motor.imagenesAPdf(jpegs.map((b) => ({ bytes: b })), 'imagen', 0);
  }, 'Enderezando cada página.');
  if (!bytes) return;
  const n = hojas.length;
  hojas = [];
  await mostrarListo({
    titulo: modo === 'cedula' ? 'Cédula escaneada' : 'Escaneo listo',
    texto: modo === 'cedula' ? 'Las dos caras a tamaño real en una hoja carta, lista para imprimir o enviar.' : 'Con los bordes rectos y el fondo limpio.',
    nombre,
    bytes,
    datos: modo === 'cedula' ? [n === 2 ? 'Frente y respaldo' : 'Solo frente', 'Hoja carta'] : [paginasTxt(n), { original: 'Color original', documento: 'Documento', gris: 'Gris', bn: 'Blanco y negro' }[filtro]],
    ayuda: 'Las fotos no se guardan en la galería: solo queda el PDF.',
  });
}

// ---------------------------------------------------------------------------
// Recortar
// ---------------------------------------------------------------------------

let editadas: Punto[] = [];

const LADO_LUPA = 128;
const AUMENTO_LUPA = 3;

function pintarRecorte(): void {
  const h = hojas[actual];
  if (!h) return;
  const c = $<HTMLCanvasElement>('#recorte-foto');
  c.width = h.chica.width;
  c.height = h.chica.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(h.chica.data), h.chica.width, h.chica.height), 0, 0);
  const caja = $('#recorte');
  for (const e of $$('.esq-r', caja)) e.remove();
  const pol = $('#recorte-svg').querySelector('polygon')!;
  const svg = $('#recorte-svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  const actualizar = () => pol.setAttribute('points', editadas.map((p) => `${p.x * 100},${p.y * 100}`).join(' '));

  // Lupa: el dedo tapa la esquina que mueve, así que arriba del dedo se ve esa zona aumentada.
  let lupa = caja.querySelector<HTMLCanvasElement>('canvas.lupa');
  if (!lupa) {
    lupa = crear('canvas', { class: 'lupa', width: Math.round(LADO_LUPA * devicePixelRatio), height: Math.round(LADO_LUPA * devicePixelRatio) });
    lupa.setAttribute('aria-hidden', 'true');
    caja.append(lupa);
  }
  const verLupa = (i: number) => {
    const b = c.getBoundingClientRect();
    const p = editadas[i];
    const px = p.x * b.width;
    const py = p.y * b.height;
    // Arriba del dedo. Si no cabe (esquinas de arriba), al lado, hacia el centro de la foto: abajo
    // la taparía la mano.
    const arriba = b.top + py - LADO_LUPA - 56 >= 8;
    let x: number;
    let y: number;
    if (arriba) {
      x = px - LADO_LUPA / 2;
      y = py - LADO_LUPA - 56;
    } else {
      x = px < b.width / 2 ? px + 48 : px - 48 - LADO_LUPA;
      y = Math.max(8 - b.top, py - LADO_LUPA / 2);
    }
    lupa!.style.left = `${Math.max(-8, Math.min(b.width - LADO_LUPA + 8, x))}px`;
    lupa!.style.top = `${y}px`;
    lupa!.hidden = false;
    const ctx = lupa!.getContext('2d')!;
    const k = lupa!.width / LADO_LUPA;
    const fuente = (LADO_LUPA / AUMENTO_LUPA) * (c.width / b.width); // píxeles de la foto que entran
    const sx = p.x * c.width - fuente / 2;
    const sy = p.y * c.height - fuente / 2;
    const m = LADO_LUPA / 2;
    ctx.save();
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, LADO_LUPA, LADO_LUPA);
    ctx.beginPath();
    ctx.arc(m, m, m - 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, LADO_LUPA, LADO_LUPA);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(c, sx, sy, fuente, fuente, 0, 0, LADO_LUPA, LADO_LUPA);
    // los dos lados que salen de esta esquina, para alinearlos con el borde de la hoja
    const escala = LADO_LUPA / fuente;
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.lineWidth = 1.5;
    for (const j of [(i + 1) % 4, (i + 3) % 4]) {
      const q = editadas[j];
      ctx.beginPath();
      ctx.moveTo(m, m);
      ctx.lineTo(m + (q.x - p.x) * c.width * escala, m + (q.y - p.y) * c.height * escala);
      ctx.stroke();
    }
    // mira
    ctx.strokeStyle = '#e5484d';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(m - 10, m);
    ctx.lineTo(m + 10, m);
    ctx.moveTo(m, m - 10);
    ctx.lineTo(m, m + 10);
    ctx.stroke();
    ctx.restore();
  };
  lupa.hidden = true;

  editadas.forEach((p, i) => {
    const esq = crear('span', { class: 'esq-r' });
    esq.style.left = `${p.x * 100}%`;
    esq.style.top = `${p.y * 100}%`;
    // Se mueve con el dedo conservando la distancia del primer toque: la esquina no salta.
    let dx = 0;
    let dy = 0;
    esq.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      esq.setPointerCapture(e.pointerId);
      const b = c.getBoundingClientRect();
      dx = editadas[i].x - (e.clientX - b.left) / b.width;
      dy = editadas[i].y - (e.clientY - b.top) / b.height;
      esq.classList.add('moviendo');
      verLupa(i);
    });
    esq.addEventListener('pointermove', (e) => {
      if (!esq.hasPointerCapture(e.pointerId)) return;
      const b = c.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (e.clientX - b.left) / b.width + dx));
      const y = Math.max(0, Math.min(1, (e.clientY - b.top) / b.height + dy));
      editadas[i] = { x, y };
      esq.style.left = `${x * 100}%`;
      esq.style.top = `${y * 100}%`;
      actualizar();
      verLupa(i);
    });
    const soltar = () => {
      esq.classList.toggle('moviendo', false);
      lupa!.hidden = true;
    };
    esq.addEventListener('pointerup', soltar);
    esq.addEventListener('pointercancel', soltar);
    caja.append(esq);
  });
  actualizar();
}

// ---------------------------------------------------------------------------

export function iniciarEscanear(): void {
  $('#cam-auto').addEventListener('click', (e) => {
    auto = !auto;
    (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String(auto));
    (e.currentTarget as HTMLElement).textContent = auto ? 'Captura automática' : 'Captura manual';
  });
  $('#cam-flash').addEventListener('click', async (e) => {
    const b = e.currentTarget as HTMLElement;
    const on = b.getAttribute('aria-pressed') !== 'true';
    try {
      await stream?.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      b.setAttribute('aria-pressed', String(on));
    } catch {
      avisar('No se pudo prender la linterna.');
    }
  });
  const selModo = segmentado($('.modos'), 'modo', (m) => {
    if (hojas.length && m !== modo) {
      hojas = [];
      pintarPila();
    }
    modo = m as Modo;
    filtro = modo === 'cedula' ? 'original' : 'documento';
    pintarPila();
  });
  $('#obturador').addEventListener('click', () => capturar());
  $('#btn-listo-cam').addEventListener('click', () => ir('revisar'));
  $('#pila-mini').addEventListener('click', () => hojas.length && ir('revisar'));
  $('#cam-galeria').addEventListener('click', async () => {
    const fs = await elegirArchivos($<HTMLInputElement>('#in-img'));
    if (!fs.length) return;
    await conProgreso('Leyendo las fotos…', async () => {
      for (const f of fs) {
        try {
          hojas.push(await nuevaHoja(await decodificar(f, LADO_FOTO)));
        } catch {
          avisar(`No pude leer «${f.name}».`);
        }
      }
    });
    if (hojas.length) ir('revisar');
  });

  alMostrar('escanear', {
    entrar() {
      pantallaActual = 'escanear';
      perdidas = 0;
      prepararDetector();
      pintarPila();
      encender().catch(mostrarError);
    },
    salir() {
      pantallaActual = '';
      apagar();
    },
  });

  // revisar
  const selFiltro = segmentado($('#seg-filtro'), 'filtro', (f) => {
    filtro = f as Filtro;
    invalidar();
    pintarRevision();
  });
  alMostrar('revisar', {
    entrar() {
      selFiltro.poner(filtro);
      const n = $<HTMLInputElement>('#rev-nombre');
      if (!n.value || n.dataset.auto === '1') {
        n.value = modo === 'cedula' ? `Cédula ${fechaCorta()}` : `Escaneo ${fechaCorta()}`;
        n.dataset.auto = '1';
      }
      actual = Math.min(actual, hojas.length - 1);
      if (!hojas.length) {
        atras();
        return;
      }
      pintarRevision();
    },
  });
  $('#rev-nombre').addEventListener('input', (e) => ((e.currentTarget as HTMLElement).dataset.auto = '0'));
  $('#rev-girar').addEventListener('click', () => {
    const h = hojas[actual];
    if (!h) return;
    h.giro = ((h.giro + 90) % 360) as Hoja['giro'];
    invalidar(h);
    pintarRevision();
  });
  $('#rev-borrar').addEventListener('click', () => {
    hojas.splice(actual, 1);
    actual = Math.max(0, actual - 1);
    if (!hojas.length) {
      atras();
      return;
    }
    pintarRevision();
  });
  $('#rev-recortar').addEventListener('click', () => {
    if (!hojas[actual]) return;
    editadas = hojas[actual].esquinas.map((p) => ({ ...p }));
    ir('recortar');
  });
  $('#btn-guardar-esc').addEventListener('click', () => guardarEscaneo());

  // recortar
  alMostrar('recortar', { entrar: pintarRecorte });
  $('#recorte-todo').addEventListener('click', () => {
    editadas = todaLaFoto();
    pintarRecorte();
  });
  $('#recorte-auto').addEventListener('click', async () => {
    const h = hojas[actual];
    const det = h && (await detectarAparte({ width: h.chica.width, height: h.chica.height, data: new Uint8ClampedArray(h.chica.data) }));
    if (!det) {
      avisar('No encontré los bordes de la hoja. Muévelos a mano.');
      return;
    }
    editadas = aFraccion(det, h.chica.width, h.chica.height);
    pintarRecorte();
  });
  $('#recorte-ok').addEventListener('click', () => {
    const h = hojas[actual];
    if (h) {
      h.esquinas = editadas;
      invalidar(h);
    }
    atras();
  });

  void selModo;
}

/** Abre el escáner en blanco. */
export function empezarEscaneo(): void {
  hojas = [];
  actual = 0;
  const n = $<HTMLInputElement>('#rev-nombre');
  n.value = '';
  n.dataset.auto = '1';
  ir('escanear');
}
