// Worker: aquí vive MuPDF, para que la pantalla no se congele mientras procesa.
import type * as mupdf from 'mupdf';
import type { Tipo } from '../censura/patrones';
import * as op from './operaciones';

interface Abierto {
  bytes: Uint8Array;
  clave?: string;
  doc: mupdf.PDFDocument;
  lectura?: op.Lectura;
}

const abiertos = new Map<number, Abierto>();
let siguiente = 1;

function abierto(id: number): Abierto {
  const a = abiertos.get(id);
  if (!a) throw new op.ErrorUsuario('El archivo ya no está abierto. Ábrelo otra vez.');
  return a;
}

function lectura(a: Abierto): op.Lectura {
  a.lectura ??= op.leerTexto(a.doc);
  return a.lectura;
}

export const metodos = {
  abrir(bytes: Uint8Array, clave?: string): { id: number; info: op.InfoPdf } {
    const doc = op.abrirPdf(bytes, clave);
    const id = siguiente++;
    abiertos.set(id, { bytes, clave, doc });
    return { id, info: op.info(doc, !!clave) };
  },
  cerrar(id: number): void {
    const a = abiertos.get(id);
    if (!a) return;
    a.doc.destroy();
    abiertos.delete(id);
  },
  dibujar(id: number, pagina: number, ancho: number): op.Imagen {
    return op.dibujar(abierto(id).doc, pagina, ancho);
  },
  comprimir(id: number, perfil: op.Perfil, opciones: op.OpcionesComprimir): op.ResultadoComprimir {
    const a = abierto(id);
    return op.comprimir(a.bytes, perfil, opciones, a.clave);
  },
  unir(partes: op.Parte[], opciones: { portada: boolean; titulo: string }): Uint8Array {
    return op.unir(partes, opciones);
  },
  organizar(id: number, orden: op.PaginaOrden[]): Uint8Array {
    const a = abierto(id);
    return op.organizar(a.bytes, orden, a.clave);
  },
  proteger(id: number, clave: string, permisos: { imprimir: boolean; copiar: boolean }): Uint8Array {
    const a = abierto(id);
    return op.proteger(a.bytes, clave, permisos, a.clave);
  },
  quitarClave(id: number): Uint8Array {
    const a = abierto(id);
    return op.quitarClave(a.bytes, a.clave);
  },
  firmar(id: number, firmas: op.Firma[]): Uint8Array {
    const a = abierto(id);
    return op.firmar(a.bytes, firmas, a.clave);
  },
  imagenesAPdf(imagenes: op.ImagenPagina[], formato: op.Formato, margen: number): Uint8Array {
    return op.imagenesAPdf(imagenes, formato, margen);
  },
  cedulaAPdf(frente: Uint8Array, respaldo: Uint8Array | null): Uint8Array {
    return op.cedulaAPdf(frente, respaldo);
  },
  buscarDatos(id: number, tipos: Tipo[], terminos: string[]): op.Encontrado[] {
    return op.buscarDatos(lectura(abierto(id)), tipos, terminos);
  },
  censurar(id: number, zonas: op.ZonaCensura[], textos: string[]): op.ResultadoCensura {
    const a = abierto(id);
    return op.censurar(a.bytes, zonas, textos, a.clave);
  },
  buscarPalabra(id: number, termino: string): { pagina: number; rects: op.Rect[] }[] {
    return op.buscarPalabra(lectura(abierto(id)), termino);
  },
  coberturaDeImagen(id: number, pagina: number): number {
    return op.coberturaDeImagen(abierto(id).doc, pagina);
  },
  indice(id: number): op.EntradaIndice[] {
    return op.indice(abierto(id).doc);
  },
  enlaces(id: number, pagina: number): op.Enlace[] {
    return op.enlaces(abierto(id).doc, pagina);
  },
};

export type Metodos = typeof metodos;

export interface Pedido {
  n: number;
  metodo: keyof Metodos;
  args: unknown[];
}

export type Respuesta =
  | { n: number; ok: true; valor: unknown }
  | { n: number; ok: false; mensaje: string; codigo: string; deUsuario: boolean };

/** Buffers que se pueden pasar sin copiar. */
function transferibles(v: unknown, out: Transferable[] = [], vistos = new Set<unknown>()): Transferable[] {
  if (!v || typeof v !== 'object' || vistos.has(v)) return out;
  vistos.add(v);
  if (ArrayBuffer.isView(v)) {
    if (v.buffer instanceof ArrayBuffer && !out.includes(v.buffer)) out.push(v.buffer);
    return out;
  }
  for (const x of Object.values(v)) transferibles(x, out, vistos);
  return out;
}

const ambito = globalThis as unknown as {
  onmessage: ((e: MessageEvent<Pedido>) => void) | null;
  postMessage(m: Respuesta, t: Transferable[]): void;
};

if (typeof ambito.postMessage === 'function' && typeof (globalThis as { document?: unknown }).document === 'undefined') {
  ambito.onmessage = (e) => {
    const { n, metodo, args } = e.data;
    try {
      const fn = metodos[metodo] as (...a: unknown[]) => unknown;
      const valor = fn(...args);
      ambito.postMessage({ n, ok: true, valor }, transferibles(valor));
    } catch (err) {
      const deUsuario = err instanceof op.ErrorUsuario;
      ambito.postMessage(
        {
          n,
          ok: false,
          deUsuario,
          codigo: deUsuario ? (err as op.ErrorUsuario).codigo : 'interno',
          mensaje: deUsuario ? (err as Error).message : String((err as Error)?.message ?? err),
        },
        [],
      );
    }
  };
}
