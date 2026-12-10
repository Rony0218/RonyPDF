import { alMostrar, estado, mostrarListo, pintarArchivoActual } from '../app';
import { borrarAjuste, guardarAjuste, leerAjuste } from '../almacen';
import { motor } from '../motor/cliente';
import type { Rect } from '../motor/operaciones';
import { colocar, crearVisor, puntoEnPagina, type PaginaDibujada, type Visor } from '../pagina';
import { $, conProgreso, crear, fechaCorta, icono, interruptor, sinExtension } from '../util';

const TINTA = '#1c2f7a';

let firma: Blob | null = null;
let firmaBitmap: ImageBitmap | null = null;
let compuesta: { url: string; png: Uint8Array; ancho: number; alto: number } | null = null;
const puestas = new Map<number, Rect>();
let visor: Visor | null = null;
let docVisto = -1;
let conFecha: () => boolean = () => true;

async function componer(): Promise<void> {
  if (compuesta) URL.revokeObjectURL(compuesta.url);
  compuesta = null;
  if (!firmaBitmap) return;
  const w = firmaBitmap.width;
  const h = firmaBitmap.height;
  const banda = conFecha() ? Math.round(Math.max(h * 0.34, w * 0.09)) : 0;
  const c = crear('canvas', { width: w, height: h + banda });
  const ctx = c.getContext('2d')!;
  ctx.drawImage(firmaBitmap, 0, 0);
  if (banda) {
    ctx.fillStyle = '#4a5266';
    ctx.font = `${Math.round(banda * 0.62)}px "Segoe UI", Roboto, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(fechaCorta(), w / 2, h + banda * 0.55);
  }
  const blob = await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!), 'image/png'));
  compuesta = { url: URL.createObjectURL(blob), png: new Uint8Array(await blob.arrayBuffer()), ancho: c.width, alto: c.height };
}

/** Borra la firma guardada en el celular (desde «Borrar todo lo guardado»). */
export async function olvidarFirma(): Promise<void> {
  await borrarAjuste('firma');
  await cargarFirma(null);
}

async function cargarFirma(b: Blob | null): Promise<void> {
  firma = b;
  firmaBitmap?.close();
  firmaBitmap = b ? await createImageBitmap(b) : null;
  await componer();
  pintarMiFirma();
}

function pintarMiFirma(): void {
  const cont = $('#mi-firma');
  cont.replaceChildren();
  if (!firma || !compuesta) {
    const b = crear('button', { class: 'mi-firma vacia' }, crear('span', { class: 'txt' }, crear('b', { textContent: 'Dibuja tu firma' }), crear('small', { textContent: 'Con el dedo. Queda guardada en este celular.' })), icono('i-chev'));
    b.addEventListener('click', abrirLienzo);
    cont.append(b);
    return;
  }
  const cambiar = crear('button', { class: 'cambiar', textContent: 'Cambiar' });
  cambiar.addEventListener('click', abrirLienzo);
  cont.append(
    crear('div', { class: 'mi-firma' },
      crear('span', { class: 'muestra' }, crear('img', { src: URL.createObjectURL(firma), alt: 'Tu firma' })),
      crear('span', { class: 'txt' }, crear('b', { textContent: 'Tu firma' }), crear('small', { textContent: 'Toca la página para ponerla' })),
      cambiar),
  );
}

function pintarPuestas(): void {
  if (!visor) return;
  const p = visor.actual();
  const i = visor.pagina();
  for (const el of Array.from(p.capa.querySelectorAll('.firma-puesta'))) el.remove();
  const r = puestas.get(i);
  if (r && compuesta) {
    const quitar = crear('button', { class: 'quitar-z', ariaLabel: 'Quitar la firma' }, icono('i-cerrar'));
    const tirador = crear('span', { class: 'tirador' });
    const el = colocar(crear('div', { class: 'firma-puesta' }, crear('img', { src: compuesta.url, alt: '' }), quitar, tirador), r, p);
    quitar.addEventListener('pointerdown', (e) => e.stopPropagation());
    quitar.addEventListener('click', (e) => {
      e.stopPropagation();
      puestas.delete(i);
      pintarPuestas();
    });
    arrastrar(el, tirador, p, i);
    p.capa.append(el);
  }
  resumen();
}

function arrastrar(el: HTMLElement, tirador: HTMLElement, p: PaginaDibujada, i: number): void {
  let modo: 'mover' | 'tam' | null = null;
  let desde: [number, number] = [0, 0];
  let original: Rect = [0, 0, 0, 0];
  const empezar = (m: 'mover' | 'tam') => (e: PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    modo = m;
    desde = puntoEnPagina(e, p);
    original = [...puestas.get(i)!];
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  el.addEventListener('pointerdown', empezar('mover'));
  tirador.addEventListener('pointerdown', empezar('tam'));
  const mover = (e: PointerEvent) => {
    if (!modo) return;
    const [x, y] = puntoEnPagina(e, p);
    const dx = x - desde[0];
    const dy = y - desde[1];
    const [x0, y0, x1, y1] = original;
    let r: Rect;
    if (modo === 'mover') {
      const w = x1 - x0;
      const h = y1 - y0;
      const nx = Math.max(-w * 0.3, Math.min(p.ancho - w * 0.7, x0 + dx));
      const ny = Math.max(-h * 0.3, Math.min(p.alto - h * 0.7, y0 + dy));
      r = [nx, ny, nx + w, ny + h];
    } else {
      const proporcion = (y1 - y0) / (x1 - x0);
      const w = Math.max(30, Math.min(p.ancho, x1 - x0 + dx));
      r = [x0, y0, x0 + w, y0 + w * proporcion];
    }
    puestas.set(i, r);
    colocar(el, r, p);
  };
  el.addEventListener('pointermove', mover);
  tirador.addEventListener('pointermove', mover);
  const fin = () => {
    modo = null;
  };
  el.addEventListener('pointerup', fin);
  tirador.addEventListener('pointerup', fin);
  el.addEventListener('pointercancel', fin);
}

function resumen(): void {
  const n = puestas.size;
  const b = $<HTMLButtonElement>('#btn-firmar');
  if (!firma) $('#firma-resumen').textContent = 'Falta tu firma';
  else if (!n) $('#firma-resumen').textContent = 'Toca la página donde va la firma';
  else $('#firma-resumen').innerHTML = n === 1 ? '<b>1 firma</b> lista' : `<b>${n} firmas</b> en ${n} páginas`;
  b.disabled = !firma || !n;
}

function ponerEn(p: PaginaDibujada, i: number, x: number, y: number): void {
  if (!compuesta) return;
  const w = Math.min(p.ancho * 0.32, 190);
  const h = (w * compuesta.alto) / compuesta.ancho;
  puestas.set(i, [x - w / 2, y - h / 2, x + w / 2, y + h / 2]);
  pintarPuestas();
}

// ---------------------------------------------------------------------------
// Lienzo para dibujar la firma
// ---------------------------------------------------------------------------

let trazos: { x: number; y: number }[][] = [];

function abrirLienzo(): void {
  const hoja = $('#hoja-firma');
  hoja.hidden = false;
  const c = $<HTMLCanvasElement>('#lienzo');
  const d = Math.min(3, window.devicePixelRatio || 1);
  c.width = Math.round(c.clientWidth * d);
  c.height = Math.round(c.clientHeight * d);
  trazos = [];
  redibujar();
}

function redibujar(): void {
  const c = $<HTMLCanvasElement>('#lienzo');
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.strokeStyle = TINTA;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.6 * (c.width / c.clientWidth || 1);
  for (const t of trazos) {
    if (!t.length) continue;
    ctx.beginPath();
    ctx.moveTo(t[0].x, t[0].y);
    if (t.length === 1) ctx.lineTo(t[0].x + 0.1, t[0].y);
    for (let k = 1; k < t.length - 1; k++) {
      const mx = (t[k].x + t[k + 1].x) / 2;
      const my = (t[k].y + t[k + 1].y) / 2;
      ctx.quadraticCurveTo(t[k].x, t[k].y, mx, my);
    }
    if (t.length > 1) ctx.lineTo(t[t.length - 1].x, t[t.length - 1].y);
    ctx.stroke();
  }
  $('#lienzo-indic').hidden = trazos.length > 0;
  $<HTMLButtonElement>('#firma-usar').disabled = !trazos.some((t) => t.length > 2);
}

function iniciarLienzo(): void {
  const c = $<HTMLCanvasElement>('#lienzo');
  let actual: { x: number; y: number }[] | null = null;
  const punto = (e: PointerEvent) => {
    const b = c.getBoundingClientRect();
    return { x: ((e.clientX - b.left) / b.width) * c.width, y: ((e.clientY - b.top) / b.height) * c.height };
  };
  c.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    c.setPointerCapture(e.pointerId);
    actual = [punto(e)];
    trazos.push(actual);
    redibujar();
  });
  c.addEventListener('pointermove', (e) => {
    if (!actual) return;
    for (const ev of e.getCoalescedEvents?.() ?? [e]) actual.push(punto(ev));
    redibujar();
  });
  const fin = () => {
    actual = null;
  };
  c.addEventListener('pointerup', fin);
  c.addEventListener('pointercancel', fin);
  $('#firma-borrar').addEventListener('click', () => {
    trazos = [];
    redibujar();
  });
  for (const b of Array.from($('#hoja-firma').querySelectorAll('[data-cerrar-hoja]'))) {
    b.addEventListener('click', () => ($('#hoja-firma').hidden = true));
  }
  $('#firma-usar').addEventListener('click', async () => {
    // recorta la tinta con un margen y la guarda con fondo transparente
    const ctx = c.getContext('2d')!;
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    let x0 = width;
    let y0 = height;
    let x1 = 0;
    let y1 = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] > 20) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (x1 <= x0 || y1 <= y0) return;
    const m = Math.round(ctx.lineWidth * 2);
    x0 = Math.max(0, x0 - m);
    y0 = Math.max(0, y0 - m);
    x1 = Math.min(width - 1, x1 + m);
    y1 = Math.min(height - 1, y1 + m);
    const out = crear('canvas', { width: x1 - x0 + 1, height: y1 - y0 + 1 });
    out.getContext('2d')!.drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    const blob = await new Promise<Blob>((ok) => out.toBlob((b) => ok(b!), 'image/png'));
    await guardarAjuste('firma', blob);
    await cargarFirma(blob);
    // las firmas ya puestas toman la nueva forma
    for (const [i, r] of puestas) {
      const w = r[2] - r[0];
      puestas.set(i, [r[0], r[1], r[2], r[1] + (w * compuesta!.alto) / compuesta!.ancho]);
    }
    pintarPuestas();
    $('#hoja-firma').hidden = true;
  });
}

export function iniciarFirmar(): void {
  iniciarLienzo();
  $('#fecha-hoy').textContent = `Debajo de la firma: ${fechaCorta()}`;
  conFecha = interruptor($('#sw-fecha'), async () => {
    const antes = compuesta;
    await componer();
    if (antes && compuesta) {
      for (const [i, r] of puestas) {
        const w = r[2] - r[0];
        puestas.set(i, [r[0], r[1], r[2], r[1] + (w * compuesta.alto) / compuesta.ancho]);
      }
    }
    pintarPuestas();
  });
  leerAjuste<Blob>('firma').then((b) => cargarFirma(b ?? null));

  alMostrar('firmar', {
    entrar() {
      pintarArchivoActual($('[data-p="firmar"]'));
      const d = estado.doc;
      if (!d) return;
      if (docVisto !== d.id) {
        docVisto = d.id;
        puestas.clear();
        visor = crearVisor($('#firma-visor'), d.id, d.info.tamanos, (i, p) => {
          p.el.addEventListener('pointerup', (e) => {
            if ((e.target as HTMLElement).closest('.firma-puesta')) return;
            if (!firma) {
              abrirLienzo();
              return;
            }
            const [x, y] = puntoEnPagina(e, p);
            ponerEn(p, i, x, y);
          });
          pintarPuestas();
        });
        // empieza en la última página: casi siempre la firma va al final
        if (d.info.paginas > 1) visor.ir(d.info.paginas - 1);
      }
      resumen();
    },
  });

  $('#btn-firmar').addEventListener('click', async () => {
    const d = estado.doc;
    if (!d || !compuesta || !puestas.size) return;
    const png = compuesta.png;
    const firmas = [...puestas].map(([pagina, rect]) => ({ pagina, rect, png }));
    const bytes = await conProgreso('Firmando…', () => motor.firmar(d.id, firmas));
    if (!bytes) return;
    await mostrarListo({
      titulo: 'PDF firmado',
      texto: 'La firma quedó pegada a la página: no se puede mover ni copiar aparte.',
      nombre: `${sinExtension(d.nombre)} (firmado).pdf`,
      bytes,
      clave: d.clave,
      datos: [firmas.length === 1 ? 'Página ' + (firmas[0].pagina + 1) : `${firmas.length} páginas`, conFecha() ? `Con fecha ${fechaCorta()}` : 'Sin fecha'],
      ayuda: 'Es una firma dibujada, como en papel. No es una firma digital certificada.',
    });
  });
}
