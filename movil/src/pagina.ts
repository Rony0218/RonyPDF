// Dibujar páginas de PDF en pantalla, con una capa encima para marcas, firmas y resaltados.
// Las capas usan porcentajes de la página, así no dependen de la resolución del dibujo.
import { motor } from './motor/cliente';
import type { Rect } from './motor/operaciones';
import { crear, icono, imagenDatos } from './util';

export interface PaginaDibujada {
  el: HTMLDivElement;
  canvas: HTMLCanvasElement;
  capa: HTMLDivElement;
  ancho: number;
  alto: number;
}

const densidad = () => Math.min(2.5, window.devicePixelRatio || 1);

/** Crea el marco de la página (vacío) con la proporción correcta. */
export function marcoPagina(tam: [number, number]): PaginaDibujada {
  const [w, h] = tam;
  const canvas = crear('canvas');
  canvas.style.aspectRatio = `${w} / ${h}`;
  const capa = crear('div', { class: 'capa-marcas' });
  const el = crear('div', { class: 'pagina-real' }, canvas, capa);
  return { el, canvas, capa, ancho: w, alto: h };
}

/** Dibuja la página `i` en el marco, al ancho que tiene en pantalla. */
export async function pintar(docId: number, i: number, p: PaginaDibujada, anchoCss?: number): Promise<void> {
  const ancho = Math.round((anchoCss ?? (p.el.clientWidth || 360)) * densidad());
  const img = await motor.dibujar(docId, i, Math.max(100, Math.min(ancho, 2400)));
  p.canvas.width = img.ancho;
  p.canvas.height = img.alto;
  p.canvas.getContext('2d')!.putImageData(imagenDatos(img.pixeles, img.ancho, img.alto), 0, 0);
}

/** Pone un elemento sobre la página en la zona `r` (puntos de la página). */
export function colocar(el: HTMLElement, r: Rect, p: { ancho: number; alto: number }): HTMLElement {
  el.style.left = `${(r[0] / p.ancho) * 100}%`;
  el.style.top = `${(r[1] / p.alto) * 100}%`;
  el.style.width = `${((r[2] - r[0]) / p.ancho) * 100}%`;
  el.style.height = `${((r[3] - r[1]) / p.alto) * 100}%`;
  return el;
}

/** Punto de un evento en puntos de la página. */
export function puntoEnPagina(e: PointerEvent, p: PaginaDibujada): [number, number] {
  const b = p.el.getBoundingClientRect();
  return [((e.clientX - b.left) / b.width) * p.ancho, ((e.clientY - b.top) / b.height) * p.alto];
}

export interface Visor {
  pagina(): number;
  actual(): PaginaDibujada;
  ir(i: number): Promise<void>;
  destruir(): void;
}

/**
 * Una página a la vez, con flechas para pasar.  `alPintar` se llama cada vez que cambia la página,
 * para dibujar las marcas encima.
 */
export function crearVisor(
  cont: HTMLElement,
  docId: number,
  tamanos: [number, number][],
  alPintar: (i: number, p: PaginaDibujada) => void,
): Visor {
  let i = 0;
  let p = marcoPagina(tamanos[0]);
  let vigente = 0;
  const ant = crear('button', { class: 'btn-ico', ariaLabel: 'Página anterior' }, icono('i-izq'));
  const sig = crear('button', { class: 'btn-ico', ariaLabel: 'Página siguiente' }, icono('i-chev'));
  const txt = crear('span');
  const pag = crear('div', { class: 'paginador' }, ant, txt, sig);
  const lamina = crear('div', { class: 'lamina' });
  lamina.style.flexDirection = 'column';
  lamina.append(p.el);
  cont.replaceChildren(lamina);
  if (tamanos.length > 1) cont.append(pag);

  async function ir(n: number) {
    i = Math.max(0, Math.min(tamanos.length - 1, n));
    const yo = ++vigente;
    const nuevo = marcoPagina(tamanos[i]);
    txt.textContent = `Página ${i + 1} de ${tamanos.length}`;
    ant.disabled = i === 0;
    sig.disabled = i === tamanos.length - 1;
    p.el.replaceWith(nuevo.el);
    p = nuevo;
    alPintar(i, p);
    await pintar(docId, i, p, lamina.clientWidth - 28);
    if (yo !== vigente) return;
  }
  ant.addEventListener('click', () => ir(i - 1));
  sig.addEventListener('click', () => ir(i + 1));
  ir(0);
  return {
    pagina: () => i,
    actual: () => p,
    ir,
    destruir: () => cont.replaceChildren(),
  };
}

/** Dibuja la página en un canvas pequeño (miniaturas). */
export async function miniPagina(docId: number, i: number, ancho: number): Promise<HTMLCanvasElement> {
  const img = await motor.dibujar(docId, i, Math.round(ancho * densidad()));
  const c = crear('canvas', { width: img.ancho, height: img.alto });
  c.getContext('2d')!.putImageData(imagenDatos(img.pixeles, img.ancho, img.alto), 0, 0);
  return c;
}
