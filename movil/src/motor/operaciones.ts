// Operaciones de PDF con MuPDF.js.  Funcionan igual en el worker del navegador y en Node (pruebas).
// Cada función recibe los bytes del PDF y devuelve bytes nuevos: el original nunca se toca.
import * as mupdf from 'mupdf';
import { buscarEnTexto, buscarTerminos, type Tipo } from '../censura/patrones';
import { contexto, sinSolapes, textoDePagina, zonasDeTramo, type PaginaTexto, type Rect } from './texto';

export type { Rect } from './texto';

/** Error con un mensaje que se le puede mostrar tal cual a la persona. */
export class ErrorUsuario extends Error {
  constructor(
    mensaje: string,
    readonly codigo: 'clave-necesaria' | 'clave-incorrecta' | 'no-es-pdf' | 'otro' = 'otro',
  ) {
    super(mensaje);
    this.name = 'ErrorUsuario';
  }
}

// Ojo: «garbage=compact» y «deduplicate» renumeran los objetos y, si antes se leyó algún objeto desde
// JavaScript, MuPDF.js 1.28 pierde imágenes al guardar.  «garbage=yes» solo quita lo que sobra.
const OPCIONES_GUARDAR = 'garbage=yes,compress=yes,objstms=yes';

function copiar(buf: mupdf.Buffer): Uint8Array {
  const out = buf.asUint8Array().slice();
  buf.destroy();
  return out;
}

export function guardar(doc: mupdf.PDFDocument, extra = ''): Uint8Array {
  return copiar(doc.saveToBuffer(extra ? `${OPCIONES_GUARDAR},${extra}` : OPCIONES_GUARDAR));
}

export function abrirPdf(bytes: Uint8Array, clave?: string): mupdf.PDFDocument {
  let doc: mupdf.Document;
  try {
    doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  } catch {
    throw new ErrorUsuario('Este archivo no parece un PDF o está dañado.', 'no-es-pdf');
  }
  if (doc.needsPassword()) {
    if (!clave) {
      doc.destroy();
      throw new ErrorUsuario('Este PDF tiene clave. Escríbela para abrirlo.', 'clave-necesaria');
    }
    if (!doc.authenticatePassword(clave)) {
      doc.destroy();
      throw new ErrorUsuario('La clave no es correcta.', 'clave-incorrecta');
    }
  }
  const pdf = doc.asPDF();
  if (!pdf) throw new ErrorUsuario('Este archivo no parece un PDF o está dañado.', 'no-es-pdf');
  return pdf;
}

// ---------------------------------------------------------------------------
// Información y vista
// ---------------------------------------------------------------------------

export interface InfoPdf {
  paginas: number;
  /** tiene cifrado (con clave para abrir o solo con restricciones) */
  cifrado: boolean;
  /** pide clave para abrir */
  conClave: boolean;
  titulo: string;
  /** tamaño de cada página en puntos, ya girada */
  tamanos: [number, number][];
  /** la primera página es casi toda una imagen (escaneo) */
  escaneado: boolean;
}

export function info(doc: mupdf.PDFDocument, conClave: boolean): InfoPdf {
  const n = doc.countPages();
  const tamanos: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const p = doc.loadPage(i);
    const b = p.getBounds();
    tamanos.push([b[2] - b[0], b[3] - b[1]]);
    p.destroy();
  }
  const cifrado = doc.getMetaData('encryption') !== 'None' && !!doc.getMetaData('encryption');
  return {
    paginas: n,
    cifrado,
    conClave,
    titulo: doc.getMetaData('info:Title') ?? '',
    tamanos,
    escaneado: n > 0 && coberturaDeImagen(doc, 0) > 0.5,
  };
}

/** Fracción de la página tapada por imágenes (aprox.: suma de áreas, máximo 1). */
export function coberturaDeImagen(doc: mupdf.PDFDocument, i: number): number {
  const page = doc.loadPage(i);
  const b = page.getBounds();
  const area = (b[2] - b[0]) * (b[3] - b[1]) || 1;
  let tapada = 0;
  const dev = new mupdf.Device({
    fillImage(_img: mupdf.Image, ctm: mupdf.Matrix) {
      const r = mupdf.Rect.transform([0, 0, 1, 1], ctm);
      const x0 = Math.max(r[0], b[0]);
      const y0 = Math.max(r[1], b[1]);
      const x1 = Math.min(r[2], b[2]);
      const y1 = Math.min(r[3], b[3]);
      if (x1 > x0 && y1 > y0) tapada += (x1 - x0) * (y1 - y0);
    },
  });
  page.runPageContents(dev, mupdf.Matrix.identity);
  dev.close();
  dev.destroy();
  page.destroy();
  return Math.min(1, tapada / area);
}

export interface Imagen {
  ancho: number;
  alto: number;
  /** RGBA */
  pixeles: Uint8ClampedArray;
}

/** Dibuja la página `i` con `ancho` píxeles de ancho. */
export function dibujar(doc: mupdf.PDFDocument, i: number, ancho: number): Imagen {
  const page = doc.loadPage(i);
  const b = page.getBounds();
  const escala = ancho / (b[2] - b[0]);
  // Fondo blanco opaco: muchas páginas no pintan su fondo, y con transparencia las miniaturas en JPEG
  // salían negras (y MuPDF entrega el alfa premultiplicado, que el canvas no espera).
  const m = mupdf.Matrix.scale(escala, escala);
  const caja: mupdf.Rect = [Math.floor(b[0] * escala), Math.floor(b[1] * escala), Math.ceil(b[2] * escala), Math.ceil(b[3] * escala)];
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, caja, true);
  pix.clear(255);
  const dev = new mupdf.DrawDevice(m, pix);
  try {
    page.run(dev, mupdf.Matrix.identity);
    dev.close();
  } finally {
    dev.destroy();
  }
  const out: Imagen = { ancho: pix.getWidth(), alto: pix.getHeight(), pixeles: pix.getPixels().slice() };
  pix.destroy();
  page.destroy();
  return out;
}

// ---------------------------------------------------------------------------
// Comprimir
// ---------------------------------------------------------------------------

export type Perfil = 'whatsapp' | 'correo' | 'imprimir';

interface Nivel {
  /** se reducen las imágenes que pasen de este dpi */
  umbral: number;
  /** dpi al que quedan */
  destino: number;
  calidad: number;
  /** las imágenes sin pérdida (PNG, capturas) también pasan a JPEG */
  sinPerdidaAJpeg: boolean;
}

// Los mismos niveles de la versión de escritorio (core.py), más uno para imprimir.
const NIVELES: Record<'imprimir' | 'media' | 'alta' | 'maxima', Nivel> = {
  imprimir: { umbral: 400, destino: 300, calidad: 85, sinPerdidaAJpeg: false },
  media: { umbral: 180, destino: 150, calidad: 75, sinPerdidaAJpeg: false },
  alta: { umbral: 130, destino: 110, calidad: 60, sinPerdidaAJpeg: true },
  maxima: { umbral: 90, destino: 72, calidad: 45, sinPerdidaAJpeg: true },
};

export const LIMITE_WHATSAPP = 2 * 1024 * 1024;

export interface OpcionesComprimir {
  /** quitar autor, historial y comentarios internos */
  quitarOcultos: boolean;
}

export interface ResultadoComprimir {
  bytes: Uint8Array;
  antes: number;
  despues: number;
  /** no se logró bajar el peso: se devuelve el original */
  sinCambio: boolean;
}

const claveImagen = (w: number, h: number, bpc: number, n: number) => `${w}x${h}x${bpc}x${n}`;

/** dpi efectivo más bajo con que se muestra cada imagen (por su forma: ancho×alto×bpc×componentes). */
function dpiDeImagenes(doc: mupdf.PDFDocument): Map<string, number> {
  const dpi = new Map<string, number>();
  const registrar = (img: mupdf.Image, ctm: mupdf.Matrix) => {
    const w = img.getWidth();
    const h = img.getHeight();
    const anchoPt = Math.hypot(ctm[0], ctm[1]);
    const altoPt = Math.hypot(ctm[2], ctm[3]);
    if (anchoPt < 0.5 || altoPt < 0.5) return;
    const d = Math.min(w / (anchoPt / 72), h / (altoPt / 72));
    const k = claveImagen(w, h, img.getBitsPerComponent(), img.getNumberOfComponents());
    dpi.set(k, Math.min(dpi.get(k) ?? Infinity, d));
  };
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    const dev = new mupdf.Device({
      fillImage: (img: mupdf.Image, ctm: mupdf.Matrix) => registrar(img, ctm),
      fillImageMask: (img: mupdf.Image, ctm: mupdf.Matrix) => registrar(img, ctm),
      clipImageMask: (img: mupdf.Image, ctm: mupdf.Matrix) => registrar(img, ctm),
    });
    page.run(dev, mupdf.Matrix.identity);
    dev.close();
    dev.destroy();
    page.destroy();
  }
  return dpi;
}

function filtros(d: mupdf.PDFObject): string[] {
  const f = d.get('Filter');
  if (f.isName()) return [f.asName()];
  if (f.isArray()) {
    const out: string[] = [];
    for (let i = 0; i < f.length; i++) out.push(f.get(i).asName());
    return out;
  }
  return [];
}

/** Recomprime las imágenes según el nivel.  Devuelve cuántas cambió. */
function recomprimirImagenes(doc: mupdf.PDFDocument, nivel: Nivel): number {
  const dpi = dpiDeImagenes(doc);
  const total = doc.countObjects();
  const imagenes: mupdf.PDFObject[] = [];
  const mascaras = new Set<number>();
  for (let i = 1; i < total; i++) {
    const ref = doc.newIndirect(i);
    if (!ref.isStream()) continue;
    const d = ref.resolve();
    if (!d.isDictionary() || d.get('Subtype').asName() !== 'Image') continue;
    imagenes.push(ref);
    for (const k of ['SMask', 'Mask']) {
      const m = d.get(k);
      if (m.isIndirect()) mascaras.add(m.asIndirect());
    }
  }
  let cambiadas = 0;
  for (const ref of imagenes) {
    if (mascaras.has(ref.asIndirect())) continue; // las máscaras se quedan como están
    const d = ref.resolve();
    if (d.get('ImageMask').asBoolean()) continue;
    if (d.get('Mask').isArray()) continue; // transparencia por color: el JPEG la dañaría
    const bpc = d.get('BitsPerComponent').asNumber();
    if (bpc === 1) continue; // escaneos en blanco y negro: ya son livianos y el JPEG los empeora
    let img: mupdf.Image;
    try {
      img = doc.loadImage(ref);
    } catch {
      continue;
    }
    const w = img.getWidth();
    const h = img.getHeight();
    if (w * h < 64 * 64) continue;
    const efectivo = dpi.get(claveImagen(w, h, img.getBitsPerComponent(), img.getNumberOfComponents()));
    if (efectivo === undefined) continue; // no se ve en ninguna página
    const fs = filtros(d);
    const conPerdida = fs.includes('DCTDecode') || fs.includes('JPXDecode');
    let escala = 1;
    if (efectivo > nivel.umbral) escala = nivel.destino / efectivo;
    else if (conPerdida || !nivel.sinPerdidaAJpeg) continue;
    const nw = Math.max(1, Math.round(w * escala));
    const nh = Math.max(1, Math.round(h * escala));

    let base: mupdf.Pixmap;
    try {
      base = img.toPixmap();
    } catch {
      continue;
    }
    const cs = base.getColorSpace();
    const gris = !!cs && cs.isGray();
    const destinoCs = gris ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
    if (!cs || base.getAlpha() || (!gris && !cs.isRGB())) {
      const conv = base.convertToColorSpace(destinoCs, false);
      base.destroy();
      base = conv;
    }
    let final = base;
    if (nw !== w || nh !== h) {
      final = new mupdf.Pixmap(destinoCs, [0, 0, nw, nh], false);
      final.clear(255);
      const fuente = new mupdf.Image(base);
      const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, final);
      dev.fillImage(fuente, [nw, 0, 0, nh, 0, 0], 1);
      dev.close();
      dev.destroy();
      fuente.destroy();
      base.destroy();
    }
    const jpg = final.asJPEG(nivel.calidad, false).slice();
    final.destroy();
    const crudo = ref.readRawStream();
    const antes = crudo.getLength();
    crudo.destroy();
    if (jpg.length >= antes * 0.95) continue;
    ref.writeRawStream(jpg);
    d.put('Filter', doc.newName('DCTDecode'));
    d.delete('DecodeParms');
    d.delete('Decode');
    d.put('Width', doc.newInteger(nw));
    d.put('Height', doc.newInteger(nh));
    d.put('BitsPerComponent', doc.newInteger(8));
    d.put('ColorSpace', doc.newName(gris ? 'DeviceGray' : 'DeviceRGB'));
    cambiadas++;
  }
  return cambiadas;
}

/** Quita autor, título interno, metadatos XMP, miniaturas y notas adhesivas. */
export function quitarDatosOcultos(doc: mupdf.PDFDocument): void {
  const trailer = doc.getTrailer();
  const info = trailer.get('Info');
  if (info.isDictionary()) {
    for (const k of ['Author', 'Creator', 'Producer', 'Subject', 'Keywords', 'Title']) info.delete(k);
  }
  const raiz = trailer.get('Root');
  raiz.delete('Metadata');
  raiz.delete('PieceInfo');
  const n = doc.countPages();
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    const obj = page.getObject();
    obj.delete('Thumb');
    obj.delete('PieceInfo');
    for (const a of page.getAnnotations()) {
      const t = a.getType();
      if (t === 'Text' || t === 'Popup' || t === 'FileAttachment' || t === 'Sound') page.deleteAnnotation(a);
    }
    page.destroy();
  }
}

function comprimirConNivel(bytes: Uint8Array, clave: string | undefined, nivel: Nivel, op: OpcionesComprimir) {
  const doc = abrirPdf(bytes, clave);
  try {
    recomprimirImagenes(doc, nivel);
    try {
      doc.subsetFonts();
    } catch {
      // algunas fuentes no se dejan recortar: se quedan completas
    }
    if (op.quitarOcultos) quitarDatosOcultos(doc);
    return guardar(doc);
  } finally {
    doc.destroy();
  }
}

export function comprimir(
  bytes: Uint8Array,
  perfil: Perfil,
  op: OpcionesComprimir,
  clave?: string,
): ResultadoComprimir {
  let out: Uint8Array;
  if (perfil === 'imprimir') out = comprimirConNivel(bytes, clave, NIVELES.imprimir, op);
  else if (perfil === 'correo') out = comprimirConNivel(bytes, clave, NIVELES.media, op);
  else {
    out = comprimirConNivel(bytes, clave, NIVELES.alta, op);
    if (out.length > LIMITE_WHATSAPP) {
      const mas = comprimirConNivel(bytes, clave, NIVELES.maxima, op);
      if (mas.length < out.length) out = mas;
    }
  }
  // si baja menos del 3 %, no vale la pena perder calidad: se deja el original
  if (out.length > bytes.length * 0.97) {
    return { bytes, antes: bytes.length, despues: bytes.length, sinCambio: true };
  }
  return { bytes: out, antes: bytes.length, despues: out.length, sinCambio: false };
}

// ---------------------------------------------------------------------------
// Unir, organizar
// ---------------------------------------------------------------------------

export interface Parte {
  nombre: string;
  bytes: Uint8Array;
  clave?: string;
}

/** Codifica texto en WinAnsi para las fuentes estándar (lo que no cabe queda como «?»). */
function winAnsi(texto: string): number[] {
  const especiales: Record<string, number> = {
    '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94,
    '•': 0x95, '–': 0x96, '—': 0x97,
  };
  const out: number[] = [];
  for (const c of texto.normalize('NFC')) {
    const cp = c.codePointAt(0)!;
    if (especiales[c] !== undefined) out.push(especiales[c]);
    else if (cp >= 32 && cp < 256 && !(cp >= 0x80 && cp < 0xa0)) out.push(cp);
    else out.push(0x3f);
  }
  return out;
}

function cadenaPdf(texto: string): number[] {
  const out = [0x28];
  for (const b of winAnsi(texto)) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out.push(0x5c);
    out.push(b);
  }
  out.push(0x29);
  return out;
}

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

/** Ancho aproximado de un texto en Helvetica (en unidades de 1/1000 del tamaño). */
function anchoHelvetica(texto: string, fuente: mupdf.Font): number {
  let w = 0;
  for (const c of texto) w += fuente.advanceGlyph(fuente.encodeCharacter(c.codePointAt(0)!), 0);
  return w;
}

function recortarTexto(texto: string, max: number, tam: number, fuente: mupdf.Font): string {
  if (anchoHelvetica(texto, fuente) * tam <= max) return texto;
  let t = texto;
  while (t.length > 1 && anchoHelvetica(t + '…', fuente) * tam > max) t = t.slice(0, -1);
  return t + '…';
}

/** Agrega al inicio una portada con el nombre de cada parte y la página donde empieza. */
// mupdf no exporta el tipo de destino de enlace; se toma de la firma de formatLinkURI.
type DestinoEnlace = Parameters<mupdf.Document['formatLinkURI']>[0];

function agregarPortada(doc: mupdf.PDFDocument, titulo: string, partes: { nombre: string; pagina: number }[]) {
  const W = 612;
  const H = 792;
  const fuente = new mupdf.Font('Helvetica');
  const negrita = new mupdf.Font('Helvetica-Bold');
  const f1 = doc.addSimpleFont(fuente, 'Latin');
  const f2 = doc.addSimpleFont(negrita, 'Latin');
  const res = doc.addObject({ Font: { F1: f1, F2: f2 } });
  const c: number[] = [];
  const linea = (s: string) => c.push(...ascii(s));
  linea(`BT /F2 22 Tf 0.07 0.09 0.15 rg 72 ${H - 110} Td `);
  c.push(...cadenaPdf(recortarTexto(titulo, W - 144, 22, negrita)));
  linea(' Tj ET\n');
  linea(`BT /F1 11 Tf 0.4 0.43 0.5 rg 72 ${H - 134} Td `);
  c.push(...cadenaPdf(`${partes.length} partes`));
  linea(' Tj ET\n');
  linea(`0.86 0.88 0.92 RG 0.8 w 72 ${H - 152} m ${W - 72} ${H - 152} l S\n`);
  let y = H - 186;
  partes.forEach((p, i) => {
    if (y < 72) return;
    const nombre = recortarTexto(`${i + 1}.  ${p.nombre}`, W - 220, 12, fuente);
    const pag = `pág. ${p.pagina + 2}`;
    linea(`BT /F1 12 Tf 0.07 0.09 0.15 rg 72 ${y} Td `);
    c.push(...cadenaPdf(nombre));
    linea(` Tj ET\nBT /F1 12 Tf 0.4 0.43 0.5 rg ${(W - 72 - anchoHelvetica(pag, fuente) * 12).toFixed(2)} ${y} Td `);
    c.push(...cadenaPdf(pag));
    linea(' Tj ET\n');
    y -= 26;
  });
  const pagina = doc.addPage([0, 0, W, H], 0, res, new Uint8Array(c));
  doc.insertPage(0, pagina);
  // enlaces de cada renglón a su parte
  const portada = doc.loadPage(0);
  y = H - 186;
  partes.forEach((p) => {
    if (y < 72) return;
    portada.createLink([72, H - y - 16, W - 72, H - y + 6], doc.formatLinkURI({ type: 'Fit', page: p.pagina + 1 } as DestinoEnlace));
    y -= 26;
  });
  portada.destroy();
}

export function unir(partes: Parte[], opciones: { portada: boolean; titulo: string }): Uint8Array {
  if (partes.length < 1) throw new ErrorUsuario('Agrega al menos un archivo.');
  const out = new mupdf.PDFDocument();
  try {
    const inicios: { nombre: string; pagina: number }[] = [];
    for (const p of partes) {
      const src = abrirPdf(p.bytes, p.clave);
      inicios.push({ nombre: p.nombre.replace(/\.pdf$/i, ''), pagina: out.countPages() });
      const mapa = out.newGraftMap();
      const n = src.countPages();
      for (let i = 0; i < n; i++) mapa.graftPage(-1, src, i);
      mapa.destroy();
      src.destroy();
    }
    if (opciones.portada && partes.length > 1) agregarPortada(out, opciones.titulo, inicios);
    // marcadores: uno por parte
    const it = out.outlineIterator();
    const desfase = opciones.portada && partes.length > 1 ? 1 : 0;
    for (const p of inicios) {
      it.insert({ title: p.nombre, uri: out.formatLinkURI({ type: 'Fit', page: p.pagina + desfase } as DestinoEnlace), open: false });
    }
    it.destroy();
    return guardar(out);
  } finally {
    out.destroy();
  }
}

export interface PaginaOrden {
  /** índice de la página en el original */
  pagina: number;
  /** giro extra en grados: 0, 90, 180, 270 */
  giro: number;
}

export function organizar(bytes: Uint8Array, orden: PaginaOrden[], clave?: string): Uint8Array {
  if (!orden.length) throw new ErrorUsuario('Deja al menos una página.');
  const doc = abrirPdf(bytes, clave);
  try {
    const giros = orden.map((o) => o.giro);
    doc.rearrangePages(orden.map((o) => o.pagina));
    giros.forEach((g, i) => {
      if (!g) return;
      const obj = doc.findPage(i);
      const actual = obj.getInheritable('Rotate');
      const base = actual.isNumber() ? actual.asNumber() : 0;
      obj.put('Rotate', doc.newInteger((((base + g) % 360) + 360) % 360));
    });
    return guardar(doc);
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------
// Clave
// ---------------------------------------------------------------------------

const PERMISO = { imprimir: 4, modificar: 8, copiar: 16, anotar: 32, formularios: 256, accesibilidad: 512, armar: 1024, imprimirAlta: 2048 };

export function validarClave(clave: string): string | null {
  if (!clave) return 'Escribe una clave.';
  if (clave.includes(',')) return 'La clave no puede tener comas.';
  if (new TextEncoder().encode(clave).length > 127) return 'La clave es demasiado larga.';
  return null;
}

function claveAleatoria(): string {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function proteger(
  bytes: Uint8Array,
  clave: string,
  permisos: { imprimir: boolean; copiar: boolean },
  claveActual?: string,
): Uint8Array {
  const error = validarClave(clave);
  if (error) throw new ErrorUsuario(error);
  const doc = abrirPdf(bytes, claveActual);
  try {
    let p = -3904 | PERMISO.accesibilidad | PERMISO.formularios | PERMISO.anotar;
    if (permisos.imprimir) p |= PERMISO.imprimir | PERMISO.imprimirAlta;
    if (permisos.copiar) p |= PERMISO.copiar;
    return guardar(doc, `encrypt=aes-256,user-password=${clave},owner-password=${claveAleatoria()},permissions=${p}`);
  } finally {
    doc.destroy();
  }
}

export function quitarClave(bytes: Uint8Array, clave?: string): Uint8Array {
  const doc = abrirPdf(bytes, clave);
  try {
    return guardar(doc, 'encrypt=none');
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------
// Firmar
// ---------------------------------------------------------------------------

export interface Firma {
  pagina: number;
  /** zona en puntos de la página (como se ve, origen arriba a la izquierda) */
  rect: Rect;
  /** PNG con fondo transparente */
  png: Uint8Array;
}

export function firmar(bytes: Uint8Array, firmas: Firma[], clave?: string): Uint8Array {
  if (!firmas.length) throw new ErrorUsuario('Toca dónde va la firma.');
  const doc = abrirPdf(bytes, clave);
  try {
    for (const f of firmas) {
      const page = doc.loadPage(f.pagina);
      const a = page.createAnnotation('Stamp');
      a.setRect(f.rect);
      const img = new mupdf.Image(f.png);
      a.setStampImage(img);
      a.update();
      img.destroy();
      page.destroy();
    }
    doc.bake(true, false); // la firma pasa a ser parte de la página
    return guardar(doc);
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------
// Imágenes a PDF
// ---------------------------------------------------------------------------

export interface ImagenPagina {
  /** JPEG o PNG, ya derecho (sin orientación EXIF pendiente) */
  bytes: Uint8Array;
}

export type Formato = 'carta' | 'a4' | 'imagen';

const TAMANOS: Record<'carta' | 'a4', [number, number]> = { carta: [612, 792], a4: [595.28, 841.89] };

function agregarPaginaConImagenes(
  doc: mupdf.PDFDocument,
  W: number,
  H: number,
  colocadas: { img: mupdf.Image; x: number; y: number; w: number; h: number }[],
) {
  const xobj: Record<string, mupdf.PDFObject> = {};
  let c = '';
  colocadas.forEach((p, i) => {
    xobj[`Im${i}`] = doc.addImage(p.img);
    c += `q ${p.w.toFixed(3)} 0 0 ${p.h.toFixed(3)} ${p.x.toFixed(3)} ${p.y.toFixed(3)} cm /Im${i} Do Q\n`;
  });
  const res = doc.addObject({ XObject: xobj });
  doc.insertPage(-1, doc.addPage([0, 0, W, H], 0, res, c));
}

/**
 * Cada imagen en su página.  «imagen»: la página toma la forma de la foto, con el ancho de una hoja
 * carta.  «carta» y «a4»: la imagen se centra dentro de la hoja con un margen.
 */
export function imagenesAPdf(imagenes: ImagenPagina[], formato: Formato, margen = 0): Uint8Array {
  if (!imagenes.length) throw new ErrorUsuario('Agrega al menos una imagen.');
  const doc = new mupdf.PDFDocument();
  try {
    for (const im of imagenes) {
      const img = new mupdf.Image(im.bytes);
      const iw = img.getWidth();
      const ih = img.getHeight();
      if (formato === 'imagen') {
        const W = 612;
        const H = (W * ih) / iw;
        agregarPaginaConImagenes(doc, W, H, [{ img, x: 0, y: 0, w: W, h: H }]);
      } else {
        let [W, H] = TAMANOS[formato];
        if (iw > ih) [W, H] = [H, W];
        const m = margen;
        const e = Math.min((W - 2 * m) / iw, (H - 2 * m) / ih);
        const w = iw * e;
        const h = ih * e;
        agregarPaginaConImagenes(doc, W, H, [{ img, x: (W - w) / 2, y: (H - h) / 2, w, h }]);
      }
      img.destroy();
    }
    return guardar(doc);
  } finally {
    doc.destroy();
  }
}

/**
 * Cédula: frente y respaldo a tamaño real (85,6 × 54 mm) en una hoja carta, uno debajo del otro,
 * como la fotocopia que piden en los trámites.
 */
export function cedulaAPdf(frente: Uint8Array, respaldo: Uint8Array | null): Uint8Array {
  const doc = new mupdf.PDFDocument();
  try {
    const W = 612;
    const H = 792;
    const mm = 72 / 25.4;
    const cw = 85.6 * mm;
    const ch = 54 * mm;
    const x = (W - cw) / 2;
    const colocadas = [];
    const f = new mupdf.Image(frente);
    colocadas.push({ img: f, x, y: H - 90 - ch, w: cw, h: ch });
    let r: mupdf.Image | null = null;
    if (respaldo) {
      r = new mupdf.Image(respaldo);
      colocadas.push({ img: r, x, y: H - 90 - 2 * ch - 36, w: cw, h: ch });
    }
    agregarPaginaConImagenes(doc, W, H, colocadas);
    f.destroy();
    r?.destroy();
    return guardar(doc);
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------
// Buscar y censurar
// ---------------------------------------------------------------------------

export interface Encontrado {
  id: number;
  pagina: number;
  /** tipo de dato («cedula», «nit»…) o «termino» para palabras escritas por la persona */
  tipo: Tipo | 'termino';
  texto: string;
  contexto: string;
  /** zonas en puntos de la página, como se ve */
  rects: Rect[];
}

export interface Lectura {
  paginas: PaginaTexto[];
}

export function leerTexto(doc: mupdf.PDFDocument): Lectura {
  const n = doc.countPages();
  const paginas: PaginaTexto[] = [];
  for (let i = 0; i < n; i++) {
    const page = doc.loadPage(i);
    paginas.push(textoDePagina(page));
    page.destroy();
  }
  return { paginas };
}

/** Busca datos personales y palabras en el texto del PDF. */
export function buscarDatos(lectura: Lectura, tipos: Tipo[], terminos: string[]): Encontrado[] {
  const out: Encontrado[] = [];
  let id = 0;
  lectura.paginas.forEach((pag, i) => {
    const cand: { inicio: number; fin: number; prioridad: number; tipo: Tipo | 'termino' }[] = [];
    if (tipos.length) {
      for (const h of buscarEnTexto(pag.texto, tipos)) {
        cand.push({ inicio: h.inicio, fin: h.fin, prioridad: Math.max(0, tipos.indexOf(h.tipo)), tipo: h.tipo });
      }
    }
    const ts = terminos.map((t) => t.trim()).filter(Boolean);
    if (ts.length) {
      for (const h of buscarTerminos(pag.texto, ts)) {
        cand.push({ inicio: h.inicio, fin: h.fin, prioridad: 100, tipo: 'termino' });
      }
    }
    for (const c of sinSolapes(pag.texto, cand)) {
      const zonas = zonasDeTramo(pag, c.inicio, c.fin);
      if (!zonas.length) continue;
      out.push({
        id: id++,
        pagina: i,
        tipo: c.tipo,
        texto: pag.texto.slice(c.inicio, c.fin).replace(/\s+/g, ' ').trim(),
        contexto: contexto(pag.texto, c.inicio, c.fin),
        rects: zonas.map((z) => z.rect),
      });
    }
  });
  return out;
}

export interface ZonaCensura {
  pagina: number;
  rect: Rect;
}

export interface ResultadoCensura {
  bytes: Uint8Array;
  zonas: number;
  /** textos que se buscaron y siguen apareciendo (debería estar vacío) */
  quedan: string[];
}

/**
 * Censura de verdad: borra el texto, los dibujos y los píxeles de imagen debajo de cada zona y
 * pone un recuadro negro.  Luego vuelve a leer el resultado para comprobar que los textos ya no están.
 */
export function censurar(bytes: Uint8Array, zonas: ZonaCensura[], textos: string[], clave?: string): ResultadoCensura {
  if (!zonas.length) throw new ErrorUsuario('No hay nada marcado para censurar.');
  const doc = abrirPdf(bytes, clave);
  try {
    const porPagina = new Map<number, Rect[]>();
    for (const z of zonas) {
      const l = porPagina.get(z.pagina);
      if (l) l.push(z.rect);
      else porPagina.set(z.pagina, [z.rect]);
    }
    for (const [i, rects] of porPagina) {
      const page = doc.loadPage(i);
      for (const r of rects) {
        const a = page.createAnnotation('Redact');
        a.setRect(r);
        a.update();
      }
      page.applyRedactions(true, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, mupdf.PDFPage.REDACT_TEXT_REMOVE);
      page.destroy();
    }
    const out = guardar(doc);
    // comprobación: los textos censurados no deben poder extraerse del resultado
    const quedan: string[] = [];
    const objetivo = textos.map((t) => t.replace(/\s+/g, '')).filter((t) => t.length >= 3);
    if (objetivo.length) {
      const re = abrirPdf(out, clave);
      const todo = leerTexto(re).paginas.map((p) => p.texto.replace(/\s+/g, '')).join('\n');
      re.destroy();
      for (const t of objetivo) if (todo.includes(t)) quedan.push(t);
    }
    return { bytes: out, zonas: zonas.length, quedan };
  } finally {
    doc.destroy();
  }
}

/** Búsqueda para el visor: ignora mayúsculas y tildes. */
export function buscarPalabra(lectura: Lectura, termino: string): { pagina: number; rects: Rect[] }[] {
  const t = termino.trim();
  if (!t) return [];
  const out: { pagina: number; rects: Rect[] }[] = [];
  lectura.paginas.forEach((pag, i) => {
    for (const h of buscarTerminos(pag.texto, [t])) {
      const zonas = zonasDeTramo(pag, h.inicio, h.fin);
      if (zonas.length) out.push({ pagina: i, rects: zonas.map((z) => z.rect) });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------
// Visor: índice y enlaces
// ---------------------------------------------------------------------------

export interface EntradaIndice {
  titulo: string;
  /** página, contando desde 0 */
  pagina: number;
  /** 0 = capítulo, 1 = sección…  (máximo 3) */
  nivel: number;
}

/** El índice (marcadores) del PDF, aplanado.  Vacío si el PDF no trae. */
export function indice(doc: mupdf.PDFDocument): EntradaIndice[] {
  const out: EntradaIndice[] = [];
  const recorrer = (items: ReturnType<mupdf.PDFDocument['loadOutline']>, nivel: number) => {
    for (const it of items ?? []) {
      if (out.length >= 3000) return;
      const titulo = (it.title ?? '').replace(/\s+/g, ' ').trim();
      let pagina = it.page ?? -1;
      if (pagina < 0 && it.uri && !/^[a-z][a-z0-9+.-]*:/i.test(it.uri)) pagina = doc.resolveLink(it.uri);
      if (titulo && pagina >= 0) out.push({ titulo, pagina, nivel: Math.min(nivel, 3) });
      if (it.down) recorrer(it.down, nivel + 1);
    }
  };
  recorrer(doc.loadOutline(), 0);
  return out;
}

export interface Enlace {
  /** zona del enlace, en puntos de la página */
  rect: Rect;
  /** a otra página del mismo PDF (desde 0) */
  pagina?: number;
  /** a una dirección de internet, correo o teléfono */
  uri?: string;
}

const URI_SEGURA = /^(https?:\/\/|mailto:|tel:)/i;

/** Los enlaces de la página `i` que se pueden tocar: a otras páginas o a direcciones web seguras. */
export function enlaces(doc: mupdf.PDFDocument, i: number): Enlace[] {
  const page = doc.loadPage(i);
  const out: Enlace[] = [];
  try {
    const b = page.getBounds();
    for (const l of page.getLinks()) {
      try {
        const r = l.getBounds();
        const rect: Rect = [r[0] - b[0], r[1] - b[1], r[2] - b[0], r[3] - b[1]];
        if (rect[2] - rect[0] < 1 || rect[3] - rect[1] < 1) continue;
        const uri = l.getURI() ?? '';
        if (l.isExternal()) {
          if (URI_SEGURA.test(uri.trim())) out.push({ rect, uri: uri.trim() });
        } else {
          const p = doc.resolveLink(l);
          if (p >= 0 && p < doc.countPages()) out.push({ rect, pagina: p });
        }
      } finally {
        l.destroy();
      }
    }
  } finally {
    page.destroy();
  }
  return out;
}
