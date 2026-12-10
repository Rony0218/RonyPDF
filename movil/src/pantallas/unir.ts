import { abrirEnMotor, alMostrar, estado, miniatura, mostrarListo } from '../app';
import { prepararFoto } from '../fotos';
import { motor } from '../motor/cliente';
import type { Formato } from '../motor/operaciones';
import {
  $, conProgreso, crear, elegirArchivos, esImagen, esPdf, icono, imagenDatos, interruptor, leerArchivo, limpiarNombre,
  mostrarError, paginasTxt, segmentado, sinExtension, tamano, avisar,
} from '../util';

interface Pieza {
  nombre: string;
  bytes: Uint8Array;
  clave?: string;
  paginas: number;
  mini?: string;
  foto?: boolean;
}

// ---------------------------------------------------------------------------
// Lista ordenable (la usan Unir e Imágenes a PDF)
// ---------------------------------------------------------------------------

function pintarLista<T extends { nombre: string; mini?: string }>(
  cont: HTMLElement,
  items: T[],
  meta: (x: T) => string,
  alCambiar: () => void,
): void {
  cont.replaceChildren();
  items.forEach((x, i) => {
    const sube = crear('button', { ariaLabel: 'Subir', disabled: i === 0 }, icono('i-arriba'));
    const baja = crear('button', { ariaLabel: 'Bajar', disabled: i === items.length - 1 }, icono('i-abajo'));
    const quita = crear('button', { class: 'btn-ico', ariaLabel: `Quitar ${x.nombre}` }, icono('i-cerrar'));
    sube.addEventListener('click', () => {
      [items[i - 1], items[i]] = [items[i], items[i - 1]];
      alCambiar();
    });
    baja.addEventListener('click', () => {
      [items[i + 1], items[i]] = [items[i], items[i + 1]];
      alCambiar();
    });
    quita.addEventListener('click', () => {
      items.splice(i, 1);
      alCambiar();
    });
    const vista = x.mini ? crear('img', { class: 'foto', src: x.mini, alt: '' }) : miniatura();
    cont.append(
      crear('div', { class: 'fila-arch' },
        crear('span', { class: 'orden', textContent: String(i + 1) }),
        vista,
        crear('span', { class: 'txt' }, crear('b', { textContent: x.nombre }), crear('small', { textContent: meta(x) })),
        crear('span', { class: 'mover' }, sube, baja),
        quita),
    );
  });
}

async function miniDePdf(id: number): Promise<string | undefined> {
  try {
    const img = await motor.dibujar(id, 0, 90);
    const c = crear('canvas', { width: img.ancho, height: img.alto });
    c.getContext('2d')!.putImageData(imagenDatos(img.pixeles, img.ancho, img.alto), 0, 0);
    return c.toDataURL('image/jpeg', 0.8);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Unir
// ---------------------------------------------------------------------------

const piezas: Pieza[] = [];

async function agregarArchivos(fs: File[]): Promise<void> {
  for (const f of fs) {
    try {
      if (esPdf(f)) {
        const bytes = await leerArchivo(f);
        const r = await abrirEnMotor(bytes, f.name);
        if (!r) continue;
        const mini = await miniDePdf(r.id);
        motor.cerrar(r.id);
        piezas.push({ nombre: f.name, bytes, clave: r.clave, paginas: r.info.paginas, mini });
      } else if (esImagen(f)) {
        const foto = await prepararFoto(f);
        const bytes = await motor.imagenesAPdf([{ bytes: foto.jpeg }], 'imagen', 0);
        piezas.push({ nombre: f.name, bytes, paginas: 1, mini: foto.url, foto: true });
      } else {
        avisar(`«${f.name}» no es un PDF ni una foto.`);
      }
    } catch (e) {
      mostrarError(e);
    }
  }
}

function pintarUnir(): void {
  pintarLista($('#lista-unir'), piezas, (p) => (p.foto ? 'Foto · 1 página' : `${paginasTxt(p.paginas)} · ${tamano(p.bytes.length)}`), pintarUnir);
  const total = piezas.reduce((s, p) => s + p.paginas, 0);
  $('#unir-resumen').innerHTML = piezas.length ? `<b>${piezas.length} archivos</b> · ${paginasTxt(total)}` : 'Agrega al menos dos archivos';
  $<HTMLButtonElement>('#btn-unir').disabled = piezas.length < 2;
}

export function prepararUnir(conActual: boolean): void {
  piezas.length = 0;
  const d = estado.doc;
  if (conActual && d) {
    piezas.push({ nombre: d.nombre, bytes: d.bytes, clave: d.clave, paginas: d.info.paginas, mini: d.miniatura });
    $<HTMLInputElement>('#unir-nombre').value = `${sinExtension(d.nombre)} completo`;
  } else {
    $<HTMLInputElement>('#unir-nombre').value = 'Documento unido';
  }
}

export function iniciarUnir(): void {
  const portada = interruptor($('#sw-portada'));
  alMostrar('unir', { entrar: pintarUnir });
  $('#unir-agregar').addEventListener('click', async () => {
    const fs = await elegirArchivos($<HTMLInputElement>('#in-unir'));
    if (!fs.length) return;
    await conProgreso('Agregando…', () => agregarArchivos(fs));
    pintarUnir();
  });
  $('#btn-unir').addEventListener('click', async () => {
    const nombre = `${limpiarNombre($<HTMLInputElement>('#unir-nombre').value, 'Documento unido')}.pdf`;
    const bytes = await conProgreso('Uniendo…', () =>
      motor.unir(piezas.map((p) => ({ nombre: p.nombre, bytes: p.bytes, clave: p.clave })), { portada: portada(), titulo: sinExtension(nombre) }));
    if (!bytes) return;
    const total = piezas.reduce((s, p) => s + p.paginas, 0) + (portada() ? 1 : 0);
    await mostrarListo({
      titulo: 'PDF unido',
      texto: portada() ? 'Con una portada que dice qué hay en cada parte.' : 'Todas las partes quedaron en un solo archivo.',
      nombre,
      bytes,
      datos: [`${piezas.length} archivos`, paginasTxt(total)],
      ayuda: 'Los archivos originales no cambiaron. Si alguno tenía clave, el resultado ya no la tiene.',
    });
  });
}

/** Añade archivos que llegaron de fuera (Compartir) y abre la pantalla. */
export async function unirArchivos(fs: File[]): Promise<void> {
  piezas.length = 0;
  $<HTMLInputElement>('#unir-nombre').value = 'Documento unido';
  await conProgreso('Agregando…', () => agregarArchivos(fs));
}

// ---------------------------------------------------------------------------
// Imágenes a PDF
// ---------------------------------------------------------------------------

interface FotoLista {
  nombre: string;
  jpeg: Uint8Array;
  mini: string;
  ancho: number;
  alto: number;
}
const fotos: FotoLista[] = [];

export async function agregarFotos(fs: File[]): Promise<void> {
  for (const f of fs) {
    if (!esImagen(f)) {
      avisar(`«${f.name}» no es una foto.`);
      continue;
    }
    try {
      const p = await prepararFoto(f);
      fotos.push({ nombre: f.name, jpeg: p.jpeg, mini: p.url, ancho: p.ancho, alto: p.alto });
    } catch (e) {
      mostrarError(e);
    }
  }
  if (!$<HTMLInputElement>('#img-nombre').value) {
    $<HTMLInputElement>('#img-nombre').value = fotos.length === 1 ? sinExtension(fotos[0].nombre) : 'Fotos';
  }
}

export function vaciarFotos(): void {
  for (const f of fotos) URL.revokeObjectURL(f.mini);
  fotos.length = 0;
  $<HTMLInputElement>('#img-nombre').value = '';
}

function pintarImagenes(): void {
  pintarLista($('#lista-img'), fotos, (f) => `${f.ancho} × ${f.alto}`, pintarImagenes);
  $('#img-resumen').innerHTML = fotos.length ? `<b>${paginasTxt(fotos.length)}</b>` : 'Agrega al menos una foto';
  $<HTMLButtonElement>('#btn-img').disabled = !fotos.length;
}

export function iniciarImagenes(): void {
  const tam = segmentado($('#seg-tam'), 'tam');
  alMostrar('imagenes', { entrar: pintarImagenes });
  $('#img-agregar').addEventListener('click', async () => {
    const fs = await elegirArchivos($<HTMLInputElement>('#in-img'));
    if (!fs.length) return;
    await conProgreso('Agregando fotos…', () => agregarFotos(fs));
    pintarImagenes();
  });
  $('#btn-img').addEventListener('click', async () => {
    const nombre = `${limpiarNombre($<HTMLInputElement>('#img-nombre').value, 'Fotos')}.pdf`;
    const formato = tam.valor() as Formato;
    const bytes = await conProgreso('Creando el PDF…', () => motor.imagenesAPdf(fotos.map((f) => ({ bytes: f.jpeg })), formato, formato === 'imagen' ? 0 : 18));
    if (!bytes) return;
    await mostrarListo({
      titulo: 'PDF creado',
      texto: fotos.length === 1 ? 'La foto quedó como un PDF.' : 'Cada foto quedó en su propia página.',
      nombre,
      bytes,
      datos: [paginasTxt(fotos.length), { imagen: 'Tamaño de la foto', carta: 'Hoja carta', a4: 'Hoja A4' }[formato]],
      ayuda: 'Las fotos originales siguen en tu galería.',
    });
  });
}
