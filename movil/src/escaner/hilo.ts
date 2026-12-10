// Hilo aparte para buscar el documento: la detección tarda decenas de milisegundos por cuadro en un
// celular, y en el hilo de la pantalla trabaría la vista de la cámara.
import { detectarEsquinas, type Punto } from './procesar';

export interface PedidoDeteccion {
  n: number;
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}

export interface RespuestaDeteccion {
  n: number;
  esquinas: Punto[] | null;
  error?: string;
}

self.onmessage = (e: MessageEvent<PedidoDeteccion>) => {
  const { n, width, height, data } = e.data;
  let r: RespuestaDeteccion;
  try {
    r = { n, esquinas: detectarEsquinas({ width, height, data }) };
  } catch (err) {
    r = { n, esquinas: null, error: String(err) };
  }
  (self as unknown as Worker).postMessage(r);
};
