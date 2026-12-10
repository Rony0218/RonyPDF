// Lo que RonyPDF guarda en el celular (IndexedDB): los PDF recientes y los que llegan por Compartir.
// Nada sale del teléfono.

export interface Reciente {
  id: string;
  nombre: string;
  bytes: Blob;
  tam: number;
  fecha: number;
  paginas: number;
  conClave: boolean;
  /** hecho con RonyPDF (no abierto desde fuera) */
  hecho: boolean;
  miniatura?: Blob;
}

export interface Entrante {
  id: string;
  nombre: string;
  tipo: string;
  bytes: Blob;
  fecha: number;
}

const BASE = 'ronypdf';
const VERSION = 1;
const MAX_RECIENTES = 30;
const MAX_BYTES = 300 * 1024 * 1024;

let promesa: Promise<IDBDatabase> | null = null;

export function abrirBase(): Promise<IDBDatabase> {
  promesa ??= new Promise((ok, mal) => {
    const pedido = indexedDB.open(BASE, VERSION);
    pedido.onupgradeneeded = () => {
      const db = pedido.result;
      if (!db.objectStoreNames.contains('recientes')) db.createObjectStore('recientes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('entrantes')) db.createObjectStore('entrantes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('ajustes')) db.createObjectStore('ajustes');
    };
    pedido.onsuccess = () => ok(pedido.result);
    pedido.onerror = () => mal(pedido.error);
  });
  return promesa;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, mal) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => mal(r.error);
  });
}

async function almacen(nombre: string, modo: IDBTransactionMode = 'readonly') {
  const db = await abrirBase();
  return db.transaction(nombre, modo).objectStore(nombre);
}

export const nuevoId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export async function listarRecientes(): Promise<Reciente[]> {
  try {
    const todos = await req((await almacen('recientes')).getAll() as IDBRequest<Reciente[]>);
    return todos.sort((a, b) => b.fecha - a.fecha);
  } catch {
    return [];
  }
}

export async function leerReciente(id: string): Promise<Reciente | undefined> {
  return req((await almacen('recientes')).get(id) as IDBRequest<Reciente | undefined>);
}

export async function guardarReciente(r: Reciente): Promise<void> {
  try {
    // si ya está el mismo archivo (mismo nombre y peso), se reemplaza
    const todos = await listarRecientes();
    const st = await almacen('recientes', 'readwrite');
    for (const o of todos) if (o.id !== r.id && o.nombre === r.nombre && o.tam === r.tam) st.delete(o.id);
    st.put(r);
    // límite de cantidad y de espacio: se van los más viejos
    const quedan = [r, ...todos.filter((o) => o.id !== r.id && !(o.nombre === r.nombre && o.tam === r.tam))];
    let usado = 0;
    quedan.forEach((o, i) => {
      usado += o.tam;
      if (i >= MAX_RECIENTES || (i > 0 && usado > MAX_BYTES)) st.delete(o.id);
    });
    await new Promise<void>((ok, mal) => {
      st.transaction.oncomplete = () => ok();
      st.transaction.onerror = () => mal(st.transaction.error);
    });
  } catch (e) {
    console.warn('No se pudo guardar en recientes', e);
  }
}

export async function tocarReciente(id: string): Promise<void> {
  const r = await leerReciente(id);
  if (r) await guardarReciente({ ...r, fecha: Date.now() });
}

export async function borrarReciente(id: string): Promise<void> {
  await req((await almacen('recientes', 'readwrite')).delete(id));
}

/** Archivos que llegaron por el menú Compartir (los guarda el service worker). */
export async function tomarEntrantes(): Promise<Entrante[]> {
  try {
    const st = await almacen('entrantes', 'readwrite');
    const todos = await req(st.getAll() as IDBRequest<Entrante[]>);
    st.clear();
    return todos.sort((a, b) => a.fecha - b.fecha);
  } catch {
    return [];
  }
}

export async function leerAjuste<T>(clave: string): Promise<T | undefined> {
  try {
    return await req((await almacen('ajustes')).get(clave) as IDBRequest<T | undefined>);
  } catch {
    return undefined;
  }
}

export async function borrarAjuste(clave: string): Promise<void> {
  await req((await almacen('ajustes', 'readwrite')).delete(clave));
}

export async function guardarAjuste(clave: string, valor: unknown): Promise<void> {
  try {
    await req((await almacen('ajustes', 'readwrite')).put(valor, clave));
  } catch (e) {
    console.warn('No se pudo guardar el ajuste', e);
  }
}
