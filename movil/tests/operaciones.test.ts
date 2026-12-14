import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import * as op from '../src/motor/operaciones';

/** PDF de una página con renglones de texto en Helvetica (Latin-1). */
function pdfDeTexto(renglones: string[], paginas = 1): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const f = doc.addSimpleFont(new mupdf.Font('Helvetica'), 'Latin');
  for (let p = 0; p < paginas; p++) {
    const res = doc.addObject({ Font: { F1: f } });
    const bytes: number[] = [];
    const ascii = (s: string) => bytes.push(...Array.from(s, (c) => c.charCodeAt(0)));
    renglones.forEach((r, i) => {
      ascii(`BT /F1 12 Tf 72 ${720 - i * 20} Td (`);
      for (const c of r) {
        const cp = c.charCodeAt(0);
        if (c === '(' || c === ')' || c === '\\') bytes.push(0x5c);
        bytes.push(cp < 256 ? cp : 0x3f);
      }
      ascii(') Tj ET\n');
    });
    doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, res, new Uint8Array(bytes)));
  }
  const out = doc.saveToBuffer('').asUint8Array().slice();
  doc.destroy();
  return out;
}

/** PDF con una foto grande (sin pérdida) mostrada pequeña: mucho dpi de sobra. */
function pdfConFoto(lado = 1600): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, lado, lado], false);
  const px = pix.getPixels();
  let s = 7;
  for (let i = 0; i < px.length; i += 3) {
    const k = i / 3;
    const x = k % lado;
    const y = Math.floor(k / lado);
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    const ruido = (s >>> 24) & 0x3f;
    px[i] = (x * 191) / lado + ruido;
    px[i + 1] = (y * 191) / lado + ruido;
    px[i + 2] = ruido * 3;
  }
  const doc = new mupdf.PDFDocument();
  const ref = doc.addImage(new mupdf.Image(pix));
  const res = doc.addObject({ XObject: { Im0: ref } });
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, res, 'q 288 0 0 288 72 400 cm /Im0 Do Q'));
  const out = doc.saveToBuffer('compress=yes').asUint8Array().slice();
  doc.destroy();
  return out;
}

const ficha = [
  'Ficha de proveedor',
  'Proveedor: Estudio Digital Andino S.A.S.',
  'NIT 901.234.567-8',
  'Representante legal: Andrés Gómez Restrepo',
  'Cédula C.C. 1.036.654.321',
  'Celular 310 456 7890',
  'Correo andres.gomez@correo.com',
  'Cuenta de ahorros 4561 2378 9012',
];

describe('abrir e info', () => {
  it('lee páginas y tamaño', () => {
    const doc = op.abrirPdf(pdfDeTexto(['Hola'], 3));
    const i = op.info(doc, false);
    expect(i.paginas).toBe(3);
    expect(i.tamanos[0]).toEqual([612, 792]);
    expect(i.cifrado).toBe(false);
    expect(i.escaneado).toBe(false);
  });

  it('rechaza lo que no es PDF', () => {
    expect(() => op.abrirPdf(new TextEncoder().encode('hola, no soy un pdf'))).toThrow(op.ErrorUsuario);
  });

  it('dibuja una página al ancho pedido', () => {
    const doc = op.abrirPdf(pdfDeTexto(['Hola']));
    const img = op.dibujar(doc, 0, 300);
    expect(img.ancho).toBe(300);
    expect(img.alto).toBeGreaterThanOrEqual(388);
    expect(img.alto).toBeLessThanOrEqual(389);
    expect(img.pixeles.length).toBe(300 * img.alto * 4);
  });

  it('dibuja sobre fondo blanco opaco aunque la página no pinte su fondo', () => {
    const doc = op.abrirPdf(pdfDeTexto(['Hola']));
    const img = op.dibujar(doc, 0, 600);
    // esquina superior izquierda: blanco y opaco (antes salía transparente y el JPEG quedaba negro)
    expect(Array.from(img.pixeles.slice(0, 4))).toEqual([255, 255, 255, 255]);
    for (let i = 3; i < img.pixeles.length; i += 4) if (img.pixeles[i] !== 255) throw new Error(`alfa ${img.pixeles[i]} en ${i}`);
    // y el texto sí se dibujó
    let oscuros = 0;
    for (let i = 0; i < img.pixeles.length; i += 4) if (img.pixeles[i] < 128) oscuros++;
    expect(oscuros).toBeGreaterThan(5);
  });
});

describe('comprimir', () => {
  it('baja el peso de una foto con dpi de sobra', () => {
    const pdf = pdfConFoto();
    const r = op.comprimir(pdf, 'whatsapp', { quitarOcultos: true });
    expect(r.sinCambio).toBe(false);
    expect(r.despues).toBeLessThan(r.antes / 3);
    const doc = op.abrirPdf(r.bytes);
    expect(doc.countPages()).toBe(1);
  });

  it('cada perfil pesa menos o igual que el más fiel', () => {
    const pdf = pdfConFoto(1200);
    const w = op.comprimir(pdf, 'whatsapp', { quitarOcultos: false }).despues;
    const c = op.comprimir(pdf, 'correo', { quitarOcultos: false }).despues;
    const i = op.comprimir(pdf, 'imprimir', { quitarOcultos: false }).despues;
    expect(w).toBeLessThanOrEqual(c);
    expect(c).toBeLessThanOrEqual(i);
  });

  it('no pierde imágenes al guardar (falla de MuPDF.js con garbage=compact)', () => {
    const pdf = pdfConFoto(1200);
    for (const perfil of ['imprimir', 'correo', 'whatsapp'] as const) {
      const r = op.comprimir(pdf, perfil, { quitarOcultos: true });
      const doc = op.abrirPdf(r.bytes);
      expect(op.coberturaDeImagen(doc, 0), perfil).toBeGreaterThan(0.1);
      const img = op.dibujar(doc, 0, 200);
      // el centro de la foto no queda en blanco
      const k = (Math.round(img.alto * 0.35) * img.ancho + Math.round(img.ancho * 0.35)) * 4;
      expect(img.pixeles[k] + img.pixeles[k + 1] + img.pixeles[k + 2], perfil).toBeLessThan(700);
    }
    const prot = op.proteger(pdf, 'clave123', { imprimir: true, copiar: true });
    expect(prot.length).toBeGreaterThan(pdf.length * 0.5);
    expect(op.quitarClave(prot, 'clave123').length).toBeGreaterThan(pdf.length * 0.5);
  });

  it('si no logra bajar, devuelve el original', () => {
    const pdf = pdfDeTexto(['corto']);
    const r = op.comprimir(pdf, 'imprimir', { quitarOcultos: false });
    expect(r.despues).toBeLessThanOrEqual(r.antes);
    if (r.sinCambio) expect(r.bytes).toBe(pdf);
  });
});

describe('clave', () => {
  it('protege con AES-256 y permisos, y se puede quitar', () => {
    const pdf = pdfDeTexto(['Secreto']);
    const prot = op.proteger(pdf, 'mi clave ñ=1', { imprimir: true, copiar: false });
    expect(() => op.abrirPdf(prot)).toThrow(/clave/);
    expect(() => op.abrirPdf(prot, 'otra')).toThrow(/no es correcta/);
    const doc = op.abrirPdf(prot, 'mi clave ñ=1');
    expect(doc.getMetaData('encryption')).toMatch(/AES/);
    expect(doc.hasPermission('print')).toBe(true);
    expect(doc.hasPermission('copy')).toBe(false);
    const libre = op.quitarClave(prot, 'mi clave ñ=1');
    const d2 = op.abrirPdf(libre);
    expect(d2.needsPassword()).toBe(false);
    expect(op.info(d2, false).cifrado).toBe(false);
  });

  it('no acepta comas en la clave', () => {
    expect(op.validarClave('a,b')).toMatch(/comas/);
    expect(() => op.proteger(pdfDeTexto(['x']), 'a,b', { imprimir: true, copiar: true })).toThrow(op.ErrorUsuario);
  });

  it('comprimir un PDF con clave lo deja con la misma clave', () => {
    const prot = op.proteger(pdfConFoto(800), 'abc12345', { imprimir: true, copiar: true });
    const r = op.comprimir(prot, 'whatsapp', { quitarOcultos: false }, 'abc12345');
    expect(() => op.abrirPdf(r.bytes)).toThrow(/clave/);
    expect(op.abrirPdf(r.bytes, 'abc12345').countPages()).toBe(1);
  });
});

describe('unir y organizar', () => {
  it('une en orden y agrega portada y marcadores', () => {
    const a = pdfDeTexto(['Parte A'], 2);
    const b = pdfDeTexto(['Parte B'], 3);
    const out = op.unir(
      [
        { nombre: 'Cotización.pdf', bytes: a },
        { nombre: 'Anexos.pdf', bytes: b },
      ],
      { portada: true, titulo: 'Propuesta completa' },
    );
    const doc = op.abrirPdf(out);
    expect(doc.countPages()).toBe(6);
    const portada = op.leerTexto(doc).paginas[0].texto;
    expect(portada).toContain('Propuesta completa');
    expect(portada).toContain('Cotización');
    expect(portada).toContain('pág. 4');
    const marcadores = doc.loadOutline() ?? [];
    expect(marcadores.map((m) => m.title)).toEqual(['Cotización', 'Anexos']);
    expect(marcadores.map((m) => m.page)).toEqual([1, 3]);
  });

  it('reordena, quita y gira páginas', () => {
    const doc0 = new mupdf.PDFDocument();
    for (const t of ['uno', 'dos', 'tres']) {
      const p = op.abrirPdf(pdfDeTexto([t]));
      doc0.newGraftMap().graftPage(-1, p, 0);
    }
    const pdf = doc0.saveToBuffer('').asUint8Array().slice();
    const out = op.organizar(pdf, [
      { pagina: 2, giro: 90 },
      { pagina: 0, giro: 0 },
    ]);
    const doc = op.abrirPdf(out);
    expect(doc.countPages()).toBe(2);
    const textos = op.leerTexto(doc).paginas.map((p) => p.texto.trim());
    expect(textos).toEqual(['tres', 'uno']);
    expect(doc.findPage(0).getInheritable('Rotate').asNumber()).toBe(90);
  });
});

describe('firmar', () => {
  it('la firma queda dentro de la página, sin anotaciones', () => {
    const pdf = pdfDeTexto(['Contrato']);
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 120, 40], true);
    pix.clear(0);
    const png = pix.asPNG().slice();
    const out = op.firmar(pdf, [{ pagina: 0, rect: [100, 600, 280, 660], png }]);
    const doc = op.abrirPdf(out);
    const page = doc.loadPage(0);
    expect(page.getAnnotations().length).toBe(0);
    expect(op.coberturaDeImagen(doc, 0)).toBeGreaterThan(0);
  });
});

describe('imágenes a PDF', () => {
  const jpg = (w: number, h: number) => {
    const p = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
    p.clear(200);
    return p.asJPEG(80, false).slice();
  };

  it('una página por imagen, con la forma de la foto', () => {
    const out = op.imagenesAPdf([{ bytes: jpg(1000, 1500) }, { bytes: jpg(1500, 1000) }], 'imagen');
    const i = op.info(op.abrirPdf(out), false);
    expect(i.paginas).toBe(2);
    expect(i.tamanos[0][0]).toBeCloseTo(612);
    expect(i.tamanos[0][1]).toBeCloseTo(918);
    expect(i.escaneado).toBe(true);
  });

  it('carta gira la hoja si la foto es horizontal', () => {
    const out = op.imagenesAPdf([{ bytes: jpg(1500, 1000) }], 'carta', 18);
    expect(op.info(op.abrirPdf(out), false).tamanos[0]).toEqual([792, 612]);
  });

  it('cédula: las dos caras a tamaño real en una hoja carta', () => {
    const out = op.cedulaAPdf(jpg(856, 540), jpg(856, 540));
    const doc = op.abrirPdf(out);
    expect(op.info(doc, false).tamanos[0]).toEqual([612, 792]);
    expect(op.coberturaDeImagen(doc, 0)).toBeGreaterThan(0.1);
  });
});

describe('censurar', () => {
  it('encuentra los datos colombianos con su zona', () => {
    const doc = op.abrirPdf(pdfDeTexto(ficha));
    const hall = op.buscarDatos(op.leerTexto(doc), ['cedula', 'nit', 'celular', 'correo', 'cuenta'], []);
    const porTipo = (t: string) => hall.filter((h) => h.tipo === t).map((h) => h.texto);
    expect(porTipo('nit')).toEqual(['901.234.567-8']);
    expect(porTipo('cedula').join()).toContain('1.036.654.321');
    expect(porTipo('celular')).toEqual(['310 456 7890']);
    expect(porTipo('correo')).toEqual(['andres.gomez@correo.com']);
    expect(porTipo('cuenta').join()).toContain('4561 2378 9012');
    for (const h of hall) {
      expect(h.rects.length).toBeGreaterThan(0);
      const [x0, y0, x1, y1] = h.rects[0];
      expect(x1).toBeGreaterThan(x0);
      expect(y1).toBeGreaterThan(y0);
    }
  });

  it('borra el texto de verdad y no toca los renglones vecinos', () => {
    const pdf = pdfDeTexto(ficha);
    const doc = op.abrirPdf(pdf);
    const hall = op.buscarDatos(op.leerTexto(doc), ['celular', 'correo'], ['Gómez']);
    const zonas = hall.flatMap((h) => h.rects.map((rect) => ({ pagina: h.pagina, rect })));
    const r = op.censurar(pdf, zonas, hall.map((h) => h.texto));
    expect(r.quedan).toEqual([]);
    const texto = op.leerTexto(op.abrirPdf(r.bytes)).paginas[0].texto;
    expect(texto).not.toContain('310 456 7890');
    expect(texto).not.toContain('andres.gomez');
    expect(texto).not.toContain('Gómez');
    expect(texto).toContain('Cédula C.C. 1.036.654.321');
    expect(texto).toContain('Cuenta de ahorros 4561 2378 9012');
    expect(texto).toContain('Representante legal: Andrés');
  });

  it('busca palabras sin importar tildes ni mayúsculas', () => {
    const doc = op.abrirPdf(pdfDeTexto(ficha));
    const r = op.buscarPalabra(op.leerTexto(doc), 'cedula');
    expect(r.length).toBe(1);
    expect(r[0].pagina).toBe(0);
  });
});

describe('visor', () => {
  /** PDF de 3 páginas con índice (capítulo y sección) y enlaces en la primera. */
  function pdfConIndiceYEnlaces(): Uint8Array {
    const base = mupdf.PDFDocument.openDocument(pdfDeTexto(['Contenido'], 3), 'application/pdf') as mupdf.PDFDocument;
    const it = base.outlineIterator();
    it.insert({ title: 'Capítulo uno', uri: base.formatLinkURI({ type: 'Fit', chapter: 0, page: 1, x: 0, y: 0, width: 0, height: 0, zoom: 0 }), open: true });
    it.prev();
    it.down();
    it.insert({ title: '  Sección   final ', uri: base.formatLinkURI({ type: 'Fit', chapter: 0, page: 2, x: 0, y: 0, width: 0, height: 0, zoom: 0 }), open: true });
    it.destroy();
    const p = base.loadPage(0);
    p.createLink([72, 72, 200, 90], base.formatLinkURI({ type: 'Fit', chapter: 0, page: 2, x: 0, y: 0, width: 0, height: 0, zoom: 0 }));
    p.createLink([72, 100, 200, 118], 'https://example.org/informe');
    p.createLink([72, 130, 200, 148], 'javascript:alert(1)');
    p.destroy();
    const out = base.saveToBuffer('').asUint8Array().slice();
    base.destroy();
    return out;
  }

  it('lee el índice aplanado con su nivel y página', () => {
    const doc = op.abrirPdf(pdfConIndiceYEnlaces());
    expect(op.indice(doc)).toEqual([
      { titulo: 'Capítulo uno', pagina: 1, nivel: 0 },
      { titulo: 'Sección final', pagina: 2, nivel: 1 },
    ]);
  });

  it('sin índice devuelve una lista vacía', () => {
    expect(op.indice(op.abrirPdf(pdfDeTexto(['Hola'])))).toEqual([]);
  });

  it('da los enlaces internos y web, y descarta los peligrosos', () => {
    const doc = op.abrirPdf(pdfConIndiceYEnlaces());
    const e = op.enlaces(doc, 0);
    expect(e.length).toBe(2);
    const interno = e.find((x) => x.pagina !== undefined)!;
    expect(interno.pagina).toBe(2);
    expect(interno.rect[0]).toBeCloseTo(72, 0);
    expect(interno.rect[2]).toBeCloseTo(200, 0);
    expect(e.find((x) => x.uri)!.uri).toBe('https://example.org/informe');
    expect(op.enlaces(doc, 1)).toEqual([]);
  });
});
