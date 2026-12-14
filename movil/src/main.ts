import './iconos.css';
import './estilos.css';
import './estilos-app.css';
import {
  abrirArchivo, alMostrar, archivosValidos, atras, elegirPdfY, estado, iniciarListo, ir, pintarArchivoActual,
  pintarRecientes, recibirEntrantes, volverAlInicio, type Herramienta,
} from './app';
import * as almacen from './almacen';
import { precalentar } from './motor/cliente';
import { iniciarClave } from './pantallas/clave';
import { iniciarComprimir } from './pantallas/comprimir';
import { iniciarCensurar } from './pantallas/censurar';
import { empezarEscaneo, iniciarEscanear } from './pantallas/escanear';
import { iniciarFirmar, olvidarFirma } from './pantallas/firmar';
import { iniciarOrganizar } from './pantallas/organizar';
import { agregarFotos, iniciarImagenes, iniciarUnir, prepararUnir, unirArchivos, vaciarFotos } from './pantallas/unir';
import { iniciarVer, olvidarPaginasLeidas } from './pantallas/ver';
import { $, $$, avisar, conProgreso, elegirArchivos, esImagen, esPdf, mostrarError, segmentado } from './util';

// ---------------------------------------------------------------------------
// Herramientas
// ---------------------------------------------------------------------------

const CON_PDF: Herramienta[] = ['comprimir', 'censurar', 'firmar', 'proteger', 'organizar', 'quitar', 'ver'];

/** Desde el inicio: pide el archivo.  Desde «¿Qué hacemos con este PDF?»: usa el abierto. */
async function usar(h: Herramienta, desdeAcciones: boolean): Promise<void> {
  if (h === 'escanear') return empezarEscaneo();
  if (h === 'unir') {
    prepararUnir(desdeAcciones);
    return ir('unir');
  }
  if (h === 'imagenes') {
    vaciarFotos();
    const fs = await elegirArchivos($<HTMLInputElement>('#in-img'));
    if (!fs.length) return;
    await conProgreso('Agregando fotos…', () => agregarFotos(fs));
    return ir('imagenes');
  }
  if (CON_PDF.includes(h)) {
    if (desdeAcciones && estado.doc) return ir(h);
    return elegirPdfY(h);
  }
}

for (const b of $$<HTMLButtonElement>('[data-herr]')) {
  b.addEventListener('click', () => usar(b.dataset.herr as Herramienta, !!b.closest('[data-p="acciones"]')).catch(mostrarError));
}
for (const b of $$<HTMLButtonElement>('[data-ir]')) b.addEventListener('click', () => ir(b.dataset.ir as 'inicio'));
for (const b of $$('[data-atras]')) b.addEventListener('click', atras);
for (const b of $$('[data-inicio]')) b.addEventListener('click', volverAlInicio);
for (const b of $$<HTMLButtonElement>('[data-abrir]')) b.addEventListener('click', () => elegirPdfY('acciones'));
for (const b of $$<HTMLButtonElement>('[data-aviso]')) b.addEventListener('click', () => avisar(b.dataset.aviso!));

// buscador del inicio
const q = $<HTMLInputElement>('#q');
const plegar = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
q.addEventListener('input', () => {
  const t = plegar(q.value.trim());
  let hay = 0;
  for (const b of $$<HTMLElement>('#rejilla .herr')) {
    const ok = !t || plegar(`${b.textContent} ${b.dataset.k}`).split(/\s+/).some((w) => w.startsWith(t)) || plegar(b.textContent ?? '').includes(t);
    b.hidden = !ok;
    if (ok) hay++;
  }
  $('#sin-res').hidden = hay > 0;
});

// ---------------------------------------------------------------------------
// Pantallas
// ---------------------------------------------------------------------------

alMostrar('inicio', { entrar: () => void pintarRecientes() });
segmentado($('#seg-ver'), 'ver', () => void pintarRecientes());

// «Borrar todo lo guardado»: el primer toque pide confirmar; el segundo, dentro de 5 s, borra.
const borrarTodo = $<HTMLButtonElement>('#borrar-todo');
const textoBorrarTodo = borrarTodo.textContent ?? '';
let esperaBorrarTodo = 0;
function desarmarBorrarTodo(): void {
  clearTimeout(esperaBorrarTodo);
  borrarTodo.classList.remove('confirmar');
  borrarTodo.textContent = textoBorrarTodo;
}
borrarTodo.addEventListener('click', async () => {
  if (!borrarTodo.classList.contains('confirmar')) {
    borrarTodo.classList.add('confirmar');
    borrarTodo.textContent = 'Toca otra vez para borrar los recientes y tu firma';
    esperaBorrarTodo = window.setTimeout(desarmarBorrarTodo, 5000);
    return;
  }
  desarmarBorrarTodo();
  try {
    for (const r of await almacen.listarRecientes()) await almacen.borrarReciente(r.id);
    await olvidarFirma();
    olvidarPaginasLeidas();
    await pintarRecientes();
    avisar('Listo: no queda ningún archivo ni firma guardados en este celular.');
  } catch (e) {
    mostrarError(e);
  }
});
alMostrar('archivos', { entrar: () => void pintarRecientes(), salir: desarmarBorrarTodo });
let recienRecibido = false;
alMostrar('acciones', {
  entrar() {
    pintarArchivoActual($('[data-p="acciones"]'));
    $('#acc-origen').hidden = !recienRecibido;
    recienRecibido = false;
    const d = estado.doc;
    $('#acc-quitar').hidden = !d?.info.cifrado;
    $('#acc-proteger').hidden = !!d?.info.conClave;
  },
});

iniciarListo();
iniciarComprimir();
iniciarCensurar();
iniciarFirmar();
iniciarUnir();
iniciarImagenes();
iniciarClave();
iniciarOrganizar();
iniciarVer();
iniciarEscanear();

history.replaceState({ p: 'inicio', n: 0 }, '');
pintarRecientes();
precalentar();

// ---------------------------------------------------------------------------
// Archivos que llegan de otras apps
// ---------------------------------------------------------------------------

async function recibir(fs: File[]): Promise<void> {
  const validos = archivosValidos(fs);
  if (!validos.length) {
    if (fs.length) avisar('RonyPDF recibe PDF y fotos.');
    return;
  }
  const pdfs = validos.filter(esPdf);
  const fotos = validos.filter(esImagen);
  if (pdfs.length === 1 && !fotos.length) {
    if (await abrirArchivo(pdfs[0])) {
      recienRecibido = true;
      ir('acciones');
    }
  } else if (!pdfs.length) {
    vaciarFotos();
    await conProgreso('Agregando fotos…', () => agregarFotos(fotos));
    ir('imagenes');
  } else {
    await unirArchivos(validos);
    ir('unir');
  }
}

const params = new URLSearchParams(location.search);
if (params.has('recibido')) {
  history.replaceState({ p: 'inicio', n: 0 }, '', location.pathname);
  recibirEntrantes().then(recibir).catch(mostrarError);
}

// «Abrir con» en Chrome de escritorio y ChromeOS (File Handling API)
const lq = (window as unknown as { launchQueue?: { setConsumer(f: (p: { files: FileSystemFileHandle[] }) => void): void } }).launchQueue;
lq?.setConsumer(async (p) => {
  if (!p.files?.length) return;
  const fs = await Promise.all(p.files.map((h) => h.getFile()));
  recibir(fs).catch(mostrarError);
});

// ---------------------------------------------------------------------------
// Instalar y funcionar sin conexión
// ---------------------------------------------------------------------------

let pedidoInstalar: (Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }) | null = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  pedidoInstalar = e as typeof pedidoInstalar;
  $('#instalar').hidden = false;
});
$('#instalar').addEventListener('click', async () => {
  if (!pedidoInstalar) return;
  await pedidoInstalar.prompt();
  await pedidoInstalar.userChoice;
  pedidoInstalar = null;
  $('#instalar').hidden = true;
});
window.addEventListener('appinstalled', () => {
  $('#instalar').hidden = true;
  avisar('RonyPDF quedó instalado. Ya aparece en el menú Compartir.');
});

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Sin modo sin conexión', e));
}
