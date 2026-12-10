// Núcleo de la app: navegación entre pantallas, el PDF abierto, recientes y la pantalla «Listo».
import * as almacen from './almacen';
import { ErrorMotor, motor } from './motor/cliente';
import type { InfoPdf } from './motor/operaciones';
import {
  $, $$, avisar, conProgreso, crear, cuando, elegirArchivos, esImagen, esPdf, icono, imagenDatos, leerArchivo,
  mostrarError, paginasTxt, tamano,
} from './util';

export type Pantalla =
  | 'inicio' | 'archivos' | 'acciones' | 'escanear' | 'revisar' | 'recortar' | 'comprimir' | 'censurar'
  | 'firmar' | 'unir' | 'proteger' | 'quitar' | 'organizar' | 'ver' | 'imagenes' | 'listo';

export type Herramienta = 'escanear' | 'comprimir' | 'censurar' | 'firmar' | 'unir' | 'proteger' | 'organizar' | 'quitar' | 'ver' | 'imagenes';

export interface DocAbierto {
  id: number;
  nombre: string;
  bytes: Uint8Array;
  info: InfoPdf;
  clave?: string;
  recienteId: string;
  miniatura?: string;
}

export const estado = {
  doc: null as DocAbierto | null,
  pantalla: 'inicio' as Pantalla,
};

// ---------------------------------------------------------------------------
// Navegación (con el botón Atrás de Android)
// ---------------------------------------------------------------------------

interface Ganchos {
  entrar?: () => void | Promise<void>;
  salir?: () => void;
}
const ganchos: Partial<Record<Pantalla, Ganchos>> = {};
export function alMostrar(p: Pantalla, g: Ganchos): void {
  ganchos[p] = g;
}

const CON_NAV: Pantalla[] = ['inicio', 'archivos'];

function mostrar(p: Pantalla): void {
  const antes = estado.pantalla;
  if (antes !== p) ganchos[antes]?.salir?.();
  estado.pantalla = p;
  for (const s of $$<HTMLElement>('.pant')) {
    const es = s.dataset.p === p;
    if (es && s.hidden) {
      s.hidden = false;
      s.classList.remove('entra');
      void s.offsetWidth;
      s.classList.add('entra');
    } else if (!es) s.hidden = true;
  }
  $('#navinf').hidden = !CON_NAV.includes(p);
  for (const t of $$('.navinf .tab')) {
    if (t.dataset.ir === p) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  }
  document.documentElement.classList.toggle('modo-camara', p === 'escanear');
  const r = ganchos[p]?.entrar?.();
  if (r instanceof Promise) r.catch(mostrarError);
}

let profundidad = 0;

export function ir(p: Pantalla, { reemplazar = false } = {}): void {
  if (p === 'inicio') {
    volverAlInicio();
    return;
  }
  if (reemplazar) history.replaceState({ p, n: profundidad }, '');
  else history.pushState({ p, n: ++profundidad }, '');
  mostrar(p);
}

export function volverAlInicio(): void {
  if (profundidad > 0) history.go(-profundidad);
  else mostrar('inicio');
}

export function atras(): void {
  if (profundidad > 0) history.back();
  else mostrar('inicio');
}

window.addEventListener('popstate', (e) => {
  const s = e.state as { p: Pantalla; n: number } | null;
  profundidad = s?.n ?? 0;
  mostrar(s?.p ?? 'inicio');
});

// ---------------------------------------------------------------------------
// Abrir PDF
// ---------------------------------------------------------------------------

/** Pide la clave de un PDF en una hoja.  Devuelve null si la persona cierra la hoja. */
function pedirClave(nombre: string, incorrecta: boolean): Promise<string | null> {
  const hoja = $('#hoja-clave');
  const input = $<HTMLInputElement>('#clave-abrir');
  $('#clave-de').textContent = `Escribe la clave de «${nombre}» para abrirlo. Se usa solo en este celular.`;
  $('#clave-abrir-error').hidden = !incorrecta;
  input.value = '';
  hoja.hidden = false;
  setTimeout(() => input.focus(), 50);
  return new Promise((ok) => {
    const form = $<HTMLFormElement>('#form-clave');
    const fin = (v: string | null) => {
      hoja.hidden = true;
      form.removeEventListener('submit', enviar);
      for (const b of $$('[data-cerrar-hoja]', hoja)) b.removeEventListener('click', cerrar);
      ok(v);
    };
    const enviar = (e: Event) => {
      e.preventDefault();
      if (input.value) fin(input.value);
    };
    const cerrar = () => fin(null);
    form.addEventListener('submit', enviar);
    for (const b of $$('[data-cerrar-hoja]', hoja)) b.addEventListener('click', cerrar);
  });
}

/** Abre los bytes en el motor (pidiendo la clave si hace falta). */
export async function abrirEnMotor(bytes: Uint8Array, nombre: string, clave?: string) {
  let incorrecta = false;
  for (;;) {
    try {
      const r = await motor.abrir(bytes, clave);
      return { ...r, clave };
    } catch (e) {
      if (e instanceof ErrorMotor && (e.codigo === 'clave-necesaria' || e.codigo === 'clave-incorrecta')) {
        incorrecta = e.codigo === 'clave-incorrecta';
        const c = await pedirClave(nombre, incorrecta);
        if (c === null) return null;
        clave = c;
        continue;
      }
      throw e;
    }
  }
}

async function miniaturaJpeg(id: number): Promise<Blob | undefined> {
  try {
    const img = await motor.dibujar(id, 0, 180);
    const c = crear('canvas', { width: img.ancho, height: img.alto });
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    const tmp = crear('canvas', { width: img.ancho, height: img.alto });
    tmp.getContext('2d')!.putImageData(imagenDatos(img.pixeles, img.ancho, img.alto), 0, 0);
    ctx.drawImage(tmp, 0, 0);
    return await new Promise<Blob | undefined>((ok) => c.toBlob((b) => ok(b ?? undefined), 'image/jpeg', 0.8));
  } catch {
    return undefined;
  }
}

/**
 * Deja `bytes` como el PDF abierto.  Lo guarda en recientes (o actualiza su fecha).
 * Devuelve false si la persona canceló (por ejemplo, no escribió la clave).
 */
export async function abrirBytes(
  bytes: Uint8Array,
  nombre: string,
  op: { hecho?: boolean; recienteId?: string; clave?: string } = {},
): Promise<boolean> {
  const r = await conProgreso('Abriendo el PDF…', async () => abrirEnMotor(bytes, nombre, op.clave));
  if (!r) return false;
  if (estado.doc) {
    motor.cerrar(estado.doc.id).catch(() => {});
    if (estado.doc.miniatura) URL.revokeObjectURL(estado.doc.miniatura);
  }
  const mini = await miniaturaJpeg(r.id);
  const recienteId = op.recienteId ?? almacen.nuevoId();
  estado.doc = {
    id: r.id,
    nombre,
    bytes,
    info: r.info,
    clave: r.clave,
    recienteId,
    miniatura: mini ? URL.createObjectURL(mini) : undefined,
  };
  if (op.recienteId) {
    almacen.tocarReciente(op.recienteId);
  } else {
    await almacen.guardarReciente({
      id: recienteId,
      nombre,
      bytes: new Blob([bytes as BlobPart], { type: 'application/pdf' }),
      tam: bytes.length,
      fecha: Date.now(),
      paginas: r.info.paginas,
      conClave: r.info.conClave,
      hecho: !!op.hecho,
      miniatura: mini,
    });
  }
  return true;
}

export async function abrirArchivo(f: File): Promise<boolean> {
  if (!esPdf(f)) {
    avisar('Ese archivo no es un PDF.');
    return false;
  }
  return abrirBytes(await leerArchivo(f), f.name);
}

/** Abre el selector de PDF y, si la persona elige uno, va a `destino`. */
export async function elegirPdfY(destino: Pantalla, reemplazar = false): Promise<void> {
  const [f] = await elegirArchivos($<HTMLInputElement>('#in-pdf'));
  if (!f) return;
  if (await abrirArchivo(f)) ir(destino, { reemplazar });
}

export async function abrirReciente(id: string, destino: Pantalla = 'acciones'): Promise<void> {
  const r = await almacen.leerReciente(id);
  if (!r) {
    avisar('Ese archivo ya no está en el celular.');
    pintarRecientes();
    return;
  }
  if (await abrirBytes(new Uint8Array(await r.bytes.arrayBuffer()), r.nombre, { recienteId: r.id })) ir(destino);
}

// ---------------------------------------------------------------------------
// Tarjetas de archivo
// ---------------------------------------------------------------------------

export function miniatura(url?: string, clase = ''): HTMLElement {
  const m = crear('span', { class: `mini ${clase}` });
  if (url) {
    m.classList.add('real');
    m.append(crear('img', { src: url, alt: '' }));
  }
  return m;
}

export function metaDoc(d: DocAbierto): string {
  const partes = [paginasTxt(d.info.paginas), tamano(d.bytes.length)];
  if (d.info.conClave) partes.push('con clave');
  return partes.join(' · ');
}

/** Llena todas las tarjetas [data-archivo-actual] con el PDF abierto. */
export function pintarArchivoActual(raiz: ParentNode = document): void {
  const d = estado.doc;
  for (const el of $$('[data-archivo-actual]', raiz)) {
    el.replaceChildren();
    if (!d) continue;
    el.append(
      miniatura(d.miniatura),
      crear('span', { class: 'txt' }, crear('b', { textContent: d.nombre }), crear('small', { textContent: metaDoc(d) })),
    );
    const destino = el.dataset.cambiar as Pantalla | undefined;
    if (destino) {
      const b = crear('button', { class: 'cambiar', textContent: 'Cambiar' });
      b.addEventListener('click', () => elegirPdfY(destino, true));
      el.append(b);
    }
  }
}

// ---------------------------------------------------------------------------
// Recientes (inicio y archivos)
// ---------------------------------------------------------------------------

const urlsMini: string[] = [];

export async function pintarRecientes(): Promise<void> {
  const lista = await almacen.listarRecientes();
  for (const u of urlsMini.splice(0)) URL.revokeObjectURL(u);
  const url = (r: almacen.Reciente) => {
    if (!r.miniatura) return undefined;
    const u = URL.createObjectURL(r.miniatura);
    urlsMini.push(u);
    return u;
  };
  // inicio: tarjetas horizontales
  const cont = $('#recientes');
  cont.replaceChildren();
  for (const r of lista.slice(0, 8)) {
    const b = crear('button', { class: 'rec' }, miniatura(url(r)), crear('b', { textContent: r.nombre }), crear('small', { textContent: cuando(r.fecha) }));
    b.addEventListener('click', () => abrirReciente(r.id).catch(mostrarError));
    cont.append(b);
  }
  $('#sec-recientes').hidden = !lista.length;
  // archivos: lista completa
  const soloHechos = $('#seg-ver [data-ver="hechos"]').getAttribute('aria-pressed') === 'true';
  const filas = $('#lista-archivos');
  filas.replaceChildren();
  const vis = lista.filter((r) => !soloHechos || r.hecho);
  for (const r of vis) {
    const meta = [cuando(r.fecha), paginasTxt(r.paginas), r.conClave ? 'con clave' : tamano(r.tam)].join(' · ');
    const b = crear('button', { class: 'fila-acc' }, miniatura(url(r)), crear('span', { class: 'txt' }, crear('b', { textContent: r.nombre }), crear('small', { textContent: meta })));
    b.addEventListener('click', () => abrirReciente(r.id).catch(mostrarError));
    const quitar = crear('button', { class: 'quitar-rec', ariaLabel: `Borrar «${r.nombre}» de este celular` }, icono('i-papelera'));
    quitar.addEventListener('click', async () => {
      await almacen.borrarReciente(r.id);
      await pintarRecientes();
      avisar('Borrado de este celular.');
    });
    filas.append(crear('div', { class: 'fila-rec' }, b, quitar));
  }
  $('#archivos-vacio').hidden = vis.length > 0;
  $('#archivos-vacio').textContent = soloHechos
    ? 'Los PDF que hagas con RonyPDF aparecen aquí.'
    : 'Aquí aparecen los PDF que abras y los que hagas con RonyPDF.';
}

// ---------------------------------------------------------------------------
// Compartir y guardar
// ---------------------------------------------------------------------------

export function comoArchivo(bytes: Uint8Array, nombre: string, tipo = 'application/pdf'): File {
  return new File([bytes as BlobPart], nombre, { type: tipo });
}

export function descargar(bytes: Uint8Array, nombre: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  const a = crear('a', { href: url, download: nombre });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function compartir(bytes: Uint8Array, nombre: string): Promise<void> {
  const f = comoArchivo(bytes, nombre);
  if (navigator.canShare?.({ files: [f] })) {
    try {
      await navigator.share({ files: [f], title: nombre });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        descargar(bytes, nombre);
        avisar('No se pudo abrir Compartir. Lo guardé en Descargas.');
      }
    }
  } else {
    descargar(bytes, nombre);
    avisar('Este navegador no deja compartir archivos. Lo guardé en Descargas.');
  }
}

// ---------------------------------------------------------------------------
// Pantalla «Listo»
// ---------------------------------------------------------------------------

export interface Resultado {
  titulo: string;
  texto: string;
  nombre: string;
  bytes: Uint8Array;
  datos?: string[];
  nota?: string;
  ayuda?: string;
  /** si el resultado tiene clave, para poder seguir trabajando con él */
  clave?: string;
}

let ultimo: Resultado | null = null;

export async function mostrarListo(r: Resultado): Promise<void> {
  ultimo = r;
  $('#listo-titulo').textContent = r.titulo;
  $('#listo-texto').textContent = r.texto;
  $('#listo-datos').replaceChildren(...(r.datos ?? []).map((d) => crear('span', { class: 'dato', textContent: d })));
  $('#listo-nota').hidden = !r.nota;
  $('#listo-nota-txt').textContent = r.nota ?? '';
  $('#listo-ayuda').textContent = r.ayuda ?? 'El original no cambió.';
  const tarjeta = $('#listo-archivo');
  // miniatura y páginas del resultado
  let paginas = 0;
  let mini: Blob | undefined;
  try {
    const a = await motor.abrir(r.bytes, r.clave);
    paginas = a.info.paginas;
    mini = await miniaturaJpeg(a.id);
    motor.cerrar(a.id);
  } catch {
    // sin miniatura
  }
  const urlMini = mini ? URL.createObjectURL(mini) : undefined;
  tarjeta.replaceChildren(
    miniatura(urlMini),
    crear('span', { class: 'txt' }, crear('b', { textContent: r.nombre }), crear('small', { textContent: [paginas ? paginasTxt(paginas) : '', tamano(r.bytes.length)].filter(Boolean).join(' · ') })),
  );
  await almacen.guardarReciente({
    id: almacen.nuevoId(),
    nombre: r.nombre,
    bytes: new Blob([r.bytes as BlobPart], { type: 'application/pdf' }),
    tam: r.bytes.length,
    fecha: Date.now(),
    paginas,
    conClave: !!r.clave,
    hecho: true,
    miniatura: mini,
  });
  ir('listo', { reemplazar: true });
}

export function iniciarListo(): void {
  $('#listo-compartir').addEventListener('click', () => ultimo && compartir(ultimo.bytes, ultimo.nombre));
  $('#listo-guardar').addEventListener('click', () => {
    if (!ultimo) return;
    descargar(ultimo.bytes, ultimo.nombre);
    avisar('Guardado en Descargas.');
  });
  $('#listo-seguir').addEventListener('click', async () => {
    if (!ultimo) return;
    const { bytes, nombre, clave } = ultimo;
    // el resultado ya quedó en recientes: se abre como el PDF actual
    const lista = await almacen.listarRecientes();
    const reciente = lista.find((x) => x.nombre === nombre && x.tam === bytes.length);
    if (await abrirBytes(bytes, nombre, { recienteId: reciente?.id, clave })) ir('acciones', { reemplazar: true });
  });
}

// ---------------------------------------------------------------------------
// Archivos que llegan desde otras apps (menú Compartir)
// ---------------------------------------------------------------------------

export async function recibirEntrantes(): Promise<File[]> {
  const entrantes = await almacen.tomarEntrantes();
  return entrantes.map((e) => new File([e.bytes], e.nombre, { type: e.tipo }));
}

export const archivosValidos = (fs: File[]) => fs.filter((f) => esPdf(f) || esImagen(f));
