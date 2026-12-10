// Piezas pequeñas que usan todas las pantallas.

export const $ = <T extends HTMLElement = HTMLElement>(sel: string, raiz: ParentNode = document): T => {
  const el = raiz.querySelector<T>(sel);
  if (!el) throw new Error(`No existe ${sel}`);
  return el;
};
export const $$ = <T extends HTMLElement = HTMLElement>(sel: string, raiz: ParentNode = document): T[] =>
  Array.from(raiz.querySelectorAll<T>(sel));

export function crear<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...hijos: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { class: clase, ...resto } = props;
  if (clase) el.className = clase;
  Object.assign(el, resto);
  el.append(...hijos);
  return el;
}

export function icono(id: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'i');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

const numero = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 });

export function tamano(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${numero.format(bytes / (1024 * 1024))} MB`;
}

export function paginasTxt(n: number): string {
  return n === 1 ? '1 página' : `${n} páginas`;
}

export function cuando(fecha: number): string {
  const ahora = new Date();
  const d = new Date(fecha);
  const min = Math.round((ahora.getTime() - fecha) / 60000);
  if (min < 1) return 'Ahora';
  if (min < 60) return `Hace ${min} min`;
  const hoy = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate()).getTime();
  if (fecha >= hoy) return `Hoy ${d.toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' })}`;
  if (fecha >= hoy - 86400000) return 'Ayer';
  if (fecha >= hoy - 6 * 86400000) {
    const dia = d.toLocaleDateString('es-CO', { weekday: 'long' });
    return dia.charAt(0).toUpperCase() + dia.slice(1);
  }
  return d.toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }).replace('.', '');
}

export function fechaLarga(d = new Date()): string {
  return d.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function fechaCorta(d = new Date()): string {
  return d.toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' }).replace('.', '');
}

/** «Factura.pdf» → «Factura» */
export const sinExtension = (nombre: string) => nombre.replace(/\.[a-z0-9]{2,5}$/i, '');

/** Nombre de archivo válido en Android y Windows. */
export function limpiarNombre(nombre: string, porDefecto = 'Documento'): string {
  const n = nombre.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return n || porDefecto;
}

export async function leerArchivo(f: Blob): Promise<Uint8Array> {
  return new Uint8Array(await f.arrayBuffer());
}

export const esPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
export const esImagen = (f: File) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i.test(f.name);

// ---------------------------------------------------------------------------
// Aviso flotante y capa de progreso
// ---------------------------------------------------------------------------

let temporizador = 0;
export function avisar(texto: string, ms = 3200): void {
  const el = $('#aviso');
  el.textContent = texto;
  el.classList.add('ver');
  clearTimeout(temporizador);
  temporizador = window.setTimeout(() => el.classList.remove('ver'), ms);
}

let ocupado = 0;
export function mostrarProgreso(titulo: string, sub = 'Todo pasa dentro de este celular.'): void {
  ocupado++;
  $('#capa-t').textContent = titulo;
  $('#capa-s').textContent = sub;
  $('#capa').hidden = false;
}
export function ocultarProgreso(): void {
  ocupado = Math.max(0, ocupado - 1);
  if (!ocupado) $('#capa').hidden = true;
}

/** Ejecuta `fn` con la capa de progreso y muestra el error de forma amable. */
export async function conProgreso<T>(titulo: string, fn: () => Promise<T>, sub?: string): Promise<T | undefined> {
  mostrarProgreso(titulo, sub);
  // deja que la capa se pinte antes del trabajo pesado
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try {
    return await fn();
  } catch (e) {
    mostrarError(e);
    return undefined;
  } finally {
    ocultarProgreso();
  }
}

export function mostrarError(e: unknown): void {
  const err = e as { deUsuario?: boolean; message?: string; name?: string };
  console.error(e);
  if (err?.deUsuario || err?.name === 'ErrorUsuario') avisar(err.message ?? 'Algo salió mal.', 4500);
  else avisar('Algo salió mal con este archivo. Prueba otra vez o con otro PDF.', 4500);
}

// ---------------------------------------------------------------------------
// Interruptores y grupos de opciones del prototipo
// ---------------------------------------------------------------------------

export function interruptor(el: HTMLElement, alCambiar?: (v: boolean) => void): () => boolean {
  el.addEventListener('click', () => {
    if (el.getAttribute('aria-disabled') === 'true') return;
    const v = el.getAttribute('aria-checked') !== 'true';
    el.setAttribute('aria-checked', String(v));
    alCambiar?.(v);
  });
  return () => el.getAttribute('aria-checked') === 'true';
}

/** Grupo de botones con aria-pressed (uno activo).  Devuelve una función que lee el valor. */
export function segmentado(grupo: HTMLElement, attr: string, alCambiar?: (v: string) => void) {
  const botones = $$<HTMLButtonElement>(`[data-${attr}]`, grupo);
  for (const b of botones) {
    b.addEventListener('click', () => {
      for (const o of botones) o.setAttribute('aria-pressed', String(o === b));
      alCambiar?.(b.dataset[attr]!);
    });
  }
  return {
    valor: () => botones.find((b) => b.getAttribute('aria-pressed') === 'true')?.dataset[attr] ?? '',
    poner: (v: string) => {
      for (const o of botones) o.setAttribute('aria-pressed', String(o.dataset[attr] === v));
    },
  };
}

export function radios(grupo: HTMLElement, attr: string, alCambiar?: (v: string) => void) {
  const botones = $$<HTMLButtonElement>(`[data-${attr}]`, grupo);
  for (const b of botones) {
    b.addEventListener('click', () => {
      for (const o of botones) o.setAttribute('aria-checked', String(o === b));
      alCambiar?.(b.dataset[attr]!);
    });
  }
  return () => botones.find((b) => b.getAttribute('aria-checked') === 'true')?.dataset[attr] ?? '';
}

/** Abre el selector de archivos del celular. */
export function elegirArchivos(input: HTMLInputElement): Promise<File[]> {
  return new Promise((ok) => {
    input.value = '';
    const listo = () => {
      input.removeEventListener('change', listo);
      ok(Array.from(input.files ?? []));
    };
    input.addEventListener('change', listo);
    input.click();
  });
}

export function imagenDatos(pixeles: Uint8ClampedArray, ancho: number, alto: number): ImageData {
  return new ImageData(new Uint8ClampedArray(pixeles.buffer as ArrayBuffer, pixeles.byteOffset, ancho * alto * 4), ancho, alto);
}
