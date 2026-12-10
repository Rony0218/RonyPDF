// Busca el documento en el hilo aparte (src/escaner/hilo.ts) y, si el navegador no deja crear
// hilos, en el de la pantalla.
import type { PedidoDeteccion, RespuestaDeteccion } from './hilo';
import { detectarEsquinas, type Imagen, type Punto } from './procesar';

let hilo: Worker | null | undefined;
let n = 0;
const pendientes = new Map<number, (r: Punto[] | null) => void>();

function iniciar(): Worker | null {
  if (hilo !== undefined) return hilo;
  try {
    hilo = new Worker(new URL('./hilo.ts', import.meta.url), { type: 'module' });
    hilo.onmessage = (e: MessageEvent<RespuestaDeteccion>) => {
      const ok = pendientes.get(e.data.n);
      pendientes.delete(e.data.n);
      if (e.data.error) console.warn('Detección:', e.data.error);
      ok?.(e.data.esquinas);
    };
    hilo.onerror = (e) => {
      console.warn('El hilo del escáner falló; sigo en el de la pantalla.', e);
      hilo?.terminate();
      hilo = null;
      for (const ok of pendientes.values()) ok(null);
      pendientes.clear();
    };
  } catch {
    hilo = null;
  }
  return hilo;
}

/**
 * Esquinas del documento en `img`, en sus píxeles. La imagen se entrega al hilo (su memoria pasa al
 * otro lado sin copiarse), así que después de llamar no se debe volver a usar `img.data`.
 */
export function detectarAparte(img: Imagen): Promise<Punto[] | null> {
  const w = iniciar();
  if (!w) return Promise.resolve(detectarEsquinas(img));
  const id = ++n;
  const data = img.data instanceof Uint8ClampedArray && img.data.buffer instanceof ArrayBuffer
    ? (img.data as Uint8ClampedArray<ArrayBuffer>)
    : new Uint8ClampedArray(img.data);
  return new Promise((ok) => {
    pendientes.set(id, ok);
    const pedido: PedidoDeteccion = { n: id, width: img.width, height: img.height, data };
    w.postMessage(pedido, [data.buffer]);
  });
}

/** Crea el hilo por adelantado, para que el primer cuadro de la cámara no espere. */
export function prepararDetector(): void {
  iniciar();
}
