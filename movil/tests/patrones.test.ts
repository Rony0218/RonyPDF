// Pruebas de las coincidencias de texto de «Censurar datos» (src/censura/patrones.ts), portadas de
// tests/test_censura.py.  Las que necesitan un PDF, el OCR o la interfaz quedan del lado del PDF.
import { describe, it, expect } from 'vitest';
import {
  NOMBRES, NOMBRES_CATEGORIA, PATRONES, TIPOS, buscarEnTexto, buscarTerminos, buscarTodo, coincidencias,
  compilarRegex, digitoVerificacion, luhn, normalizar, plegar, validarNit, type Tipo,
} from '../src/censura/patrones';

const ACTIVOS = TIPOS.filter((k) => PATRONES[k].activo);

// ---------------------------------------------------------------- patrones

const POSITIVOS: Record<Tipo, [string, string][]> = {
  cedula: [['C.C. 1.032.456.789 de Bogotá', '1.032.456.789'], ['CC 79123456', '79123456'],
    ['cédula de ciudadanía No. 52.123.456', '52.123.456'], ['T.I. 1002345678', '1002345678'],
    ['identificación: 1032456789', '1032456789'], ['NUIP 1234567890', '1234567890'],
    ['Documento de identidad # 98.765.432', '98.765.432'], ['C. C. 1.234.567', '1.234.567']],
  nit: [['NIT 899.999.068-1', '899.999.068-1'], ['Nit: 900.123.456-7', '900.123.456-7'],
    ['899999068-1', '899999068-1'], ['NIT. 800197268', '800197268'],
    ['proveedor 899.999.068 - 1', '899.999.068 - 1']],
  celular: [['310 456 7890', '310 456 7890'], ['+57 310 456 7890', '+57 310 456 7890'],
    ['3104567890', '3104567890'], ['(310) 456-7890', '(310) 456-7890'],
    ['Cel. 310.456.7890', '310.456.7890'], ['57 300 123 4567', '57 300 123 4567']],
  telefono: [['(601) 345 6789', '(601) 345 6789'], ['Tel. 601 3456789', '601 3456789'],
    ['+57 604 444 1234', '+57 604 444 1234'], ['6013456789', '6013456789'],
    ['608-123-4567', '608-123-4567']],
  correo: [['juan.perez@gmail.com', 'juan.perez@gmail.com'], ['a_b+c@empresa.com.co', 'a_b+c@empresa.com.co'],
    ['CONTACTO@FUNDACION.ORG', 'CONTACTO@FUNDACION.ORG'], ['escribe a x@y.co hoy', 'x@y.co'],
    ['nombre-apellido@dominio.gov.co', 'nombre-apellido@dominio.gov.co']],
  cuenta: [['Cuenta de ahorros 0123-4567-8901', '0123-4567-8901'],
    ['cuenta corriente No. 12345678', '12345678'], ['Cta. No. 1234 5678 9012', '1234 5678 9012'],
    ['cuenta bancaria: 98765432101', '98765432101'], ['Ahorros # 123456789', '123456789']],
  tarjeta: [['4111 1111 1111 1111', '4111 1111 1111 1111'], ['5500-0000-0000-0004', '5500-0000-0000-0004'],
    ['4111111111111111', '4111111111111111'], ['Amex 378282246310005', '378282246310005'],
    ['6011111111111117', '6011111111111117']],
  direccion: [['Calle 45 # 12-30', 'Calle 45 # 12-30'], ['Cra. 7 No. 32-16', 'Cra. 7 No. 32-16'],
    ['Vive en Cll 100 #15-20 Sur.', 'Cll 100 #15-20 Sur'],
    ['Carrera 15A Bis # 93-47', 'Carrera 15A Bis # 93-47'],
    ['Diagonal 23 Sur # 4-56', 'Diagonal 23 Sur # 4-56'],
    ['Transversal 5 # 10 - 20', 'Transversal 5 # 10 - 20'], ['Kr30 #45A-12 Este', 'Kr30 #45A-12 Este'],
    ['Av. Boyacá No. 12-34', 'Av. Boyacá No. 12-34'],
    ['Calle 26 # 50-20 Apto 301', 'Calle 26 # 50-20 Apto 301']],
  placa: [['ABC123', 'ABC123'], ['moto ABC12D', 'ABC12D'], ['XYZ-987', 'XYZ-987'],
    ['placa KLM 456', 'KLM 456'], ['MNO12A', 'MNO12A']],
  fecha: [['15/03/1985', '15/03/1985'], ['1/1/2020', '1/1/2020'], ['31-12-1999', '31-12-1999']],
};

const NEGATIVOS: Record<Tipo, string[]> = {
  cedula: ['Total 1.032.456.789', 'Teléfono 3001234567', 'C.C. 12345', 'en 2024 hubo 1032456789',
    'CC 12345678901', '1032456789', 'Código 79.123.456'],
  nit: ['8999990681', '899.999.068-2', '899.999.068', '1.032.456.789', '3001234567', 'Radicado 123456789'],
  celular: ['1234567890', '601 234 5678', '3601234567', '31045678', '310456789012', 'C.C. 1.032.456.789'],
  telefono: ['609 123 4567', '300 123 4567', '601234', '60112345678', '345 6789', '1234567890'],
  correo: ['usuario@', '@dominio.com', 'correo arroba dominio.com', 'a@b', 'usuario@dominio', 'www.sitio.com'],
  cuenta: ['cuenta 1234567', 'cuenta con 12345678 habitantes', 'Cuentas por cobrar 12345678', '123456789012',
    'cuenta de ahorros 12', 'Ahorramos 12345678'],
  tarjeta: ['4111 1111 1111 1112', '1234 5678 9012 3456', '0000000000000000', '4111 1111 111', '3001234567',
    '9111111111111111'],
  direccion: ['Calle 45', 'la calle principal', 'Cra 7 32-16', 'Avenida 68', 'Calle 5 de mayo',
    'carrera de observación 5 km'],
  placa: ['AB1234', 'ABCD123', 'abc123', 'ABC1234', 'AB12C', 'Calle ab-123', 'NIT 899.999.068-1',
    'NIT 899', 'COP 500.000', 'COP 500', 'LEY 158 de 1998', 'USD 250', 'IVA 190'],
  fecha: ['32/01/2000', '15/13/2000', '2000/01/15'],
};

describe('patrones', () => {
  it.each(TIPOS.flatMap((k) => POSITIVOS[k].map(([t, e]) => [k, t, e] as [Tipo, string, string])))(
    'patrón positivo %s: «%s»', (clave, texto, esperado) => {
      expect(coincidencias(clave, texto)).toEqual([esperado]);
    });

  it.each(TIPOS.flatMap((k) => NEGATIVOS[k].map((t) => [k, t] as [Tipo, string])))(
    'patrón negativo %s: «%s»', (clave, texto) => {
      expect(coincidencias(clave, texto)).toEqual([]);
    });

  it('dirección leída por OCR', () => {
    // Tesseract lee el «#» como «++», «+», «*» o «H»: en el texto del OCR también se reconoce
    for (const texto of ['Calle 45 ++ 12-30 Sur, apto 301', 'Cra. 7 + 32-16', 'Carrera 15A * 93-47', 'Calle 26 H 50-20']) {
      expect(coincidencias('direccion', texto, { ocr: true }), texto).not.toEqual([]);
      expect(coincidencias('direccion', texto), texto).toEqual([]);          // en texto digital, no
    }
    expect(coincidencias('direccion', 'Calle 45 ++ 12-30 Sur, apto 301', { ocr: true })).toEqual([
      'Calle 45 ++ 12-30 Sur, apto 301']);
    for (const texto of ['Cra 7 32-16', 'Calle 45', 'Avenida 68']) {
      expect(coincidencias('direccion', texto, { ocr: true }), texto).toEqual([]);
    }
  });

  it('patrones activos por defecto', () => {
    expect(new Set(ACTIVOS)).toEqual(new Set(['cedula', 'nit', 'celular', 'telefono', 'correo', 'cuenta', 'tarjeta',
      'direccion']));
    expect(PATRONES.placa.activo || PATRONES.fecha.activo).toBe(false);
  });

  it('tabla en el orden y con los nombres de Python', () => {
    expect(TIPOS).toEqual(['cedula', 'nit', 'celular', 'telefono', 'correo', 'cuenta', 'tarjeta', 'direccion', 'placa',
      'fecha']);
    expect(NOMBRES.cedula).toBe('Cédulas y documentos de identidad');
    expect(NOMBRES.telefono).toBe('Teléfonos fijos');
    expect(NOMBRES_CATEGORIA.palabra).toBe('Palabras y nombres');
    expect(NOMBRES_CATEGORIA.placa).toBe('Placas de vehículos');
  });

  // El guion de un PDF con fuentes incrustadas sale como U+2010 y otros: el NIT conserva su dígito de
  // verificación y el celular con guiones se encuentra (antes quedaba «█████-8» y el celular sin censurar).
  it.each(['‐', '‑', '‒', '–', '−', '­', '－'])(
    'el guion tipográfico «%s» cuenta como guion', (guion) => {
      const texto = `NIT 901.234.567${guion}8 y celular 310${guion}456${guion}7890`;
      expect(coincidencias('nit', texto)).toEqual([`901.234.567${guion}8`]);
      expect(coincidencias('celular', texto)).toEqual([`310${guion}456${guion}7890`]);
      expect(normalizar(texto).length).toBe(texto.length);          // misma longitud: las zonas no se corren
    });

  it('validar NIT y Luhn', () => {
    expect(validarNit('899.999.068-1')).toBe(true);
    expect(validarNit('8999990681')).toBe(true);
    for (const dv of '023456789') expect(validarNit(`899.999.068-${dv}`), dv).toBe(false);
    expect(digitoVerificacion('800197268')).toBe(4);
    expect(validarNit('800.197.268-4')).toBe(true);
    expect(luhn('4111 1111 1111 1111')).toBe(true);
    expect(luhn('4111 1111 1111 1112')).toBe(false);
  });
});

// ---------------------------------------------------------------- búsqueda (adaptadas de las pruebas con PDF)
// El mismo texto que tendrían esas páginas, con un renglón por línea, sin pasar por el PDF.

const LINEAS = ['Listado de beneficiarios 2024', 'Nombre: María José Gómez Peña', 'C.C. 1.032.456.789 de Bogotá',
  'Empresa aliada NIT 899.999.068-1', 'Celular: 310 456 7890 (casa)', 'Correo: maria.gomez@correo.com',
  'Cuenta de ahorros 0123-4567-8901 Bancolombia', 'Dirección: Calle 45 # 12-30 Sur, Bogotá',
  'Código interno 2087654321 sin contexto', 'Fin del listado'];

describe('búsqueda en el texto de una página', () => {
  it('categorías de la lista de beneficiarios', () => {
    const texto = LINEAS.join('\n') + '\n';
    const res = buscarEnTexto(texto, ACTIVOS);
    expect(new Set(res.map((h) => h.tipo))).toEqual(new Set(['cedula', 'nit', 'celular', 'correo', 'cuenta',
      'direccion']));
    expect(res).toHaveLength(6);
    const por = Object.fromEntries(res.map((h) => [h.tipo, h]));
    expect(por.cedula.texto).toBe('1.032.456.789');           // solo el número, no «C.C.»
    expect(por.cuenta.texto).toBe('0123-4567-8901');
    expect(por.direccion.texto).toBe('Calle 45 # 12-30 Sur');
    expect(res.some((h) => h.texto.includes('2087654321'))).toBe(false);   // un número suelto no es una cédula
    for (const h of res) expect(texto.slice(h.inicio, h.fin)).toBe(h.texto);
    expect(res.map((h) => h.inicio)).toEqual([...res.map((h) => h.inicio)].sort((a, b) => a - b));
  });

  it('palabras con tildes, palabra completa y mayúsculas', () => {
    const pagina1 = 'Beneficiaria: María José Gómez\nMadre: Mariana Ospina\nC.C. 1.032.456.789\n';
    const pagina2 = 'MARIA JOSE GOMEZ firmó el acta\nRadicado 004512\n';
    const textos = (pagina: string, terminos: string[], opciones = {}) =>
      buscarTerminos(pagina, terminos, opciones).map((h) => h.texto);
    expect(textos(pagina1, ['maria jose gomez'])).toEqual(['María José Gómez']);
    expect(textos(pagina2, ['maria jose gomez'])).toEqual(['MARIA JOSE GOMEZ']);
    expect(buscarTerminos(pagina1, ['maria jose gomez']).every((h) => h.tipo === 'palabra')).toBe(true);
    // «ana» dentro de «Mariana»
    expect(textos(pagina1, ['ana']).length + textos(pagina2, ['ana']).length).toBe(1);
    expect(textos(pagina1, ['ana'], { palabraCompleta: true })).toEqual([]);
    // con mayúsculas y tildes exactas solo la primera página
    expect(textos(pagina1, ['María José Gómez'], { mayusculas: true })).toEqual(['María José Gómez']);
    expect(textos(pagina2, ['María José Gómez'], { mayusculas: true })).toEqual([]);
    // un número escrito sin puntos encuentra la cédula escrita con puntos
    expect(textos(pagina1 + pagina2, ['1032456789'])).toEqual(['1.032.456.789']);
    expect(buscarTodo(pagina1 + pagina2, { regex: [String.raw`Radicado \d{6}`] }).map((h) => [h.tipo, h.texto]))
      .toEqual([['regex', 'Radicado 004512']]);
    expect(() => compilarRegex('([')).toThrow(/^La expresión no es válida/);
  });

  it('una coincidencia en dos renglones', () => {
    const texto = 'Firmó la señora María José\nGómez Peña en Bogotá\n';
    const res = buscarTerminos(texto, ['María José Gómez']);
    expect(res.map((h) => h.texto)).toEqual(['María José\nGómez']);     // el PDF lo parte en un recuadro por renglón
  });
});

// ---------------------------------------------------------------- posiciones en el texto original

describe('posiciones UTF-16 en el texto original', () => {
  it('con un emoji y guiones tipográficos', () => {
    const texto = '😀 NIT 901.234.567‐8 y celular 310‐456‐7890';
    expect(buscarEnTexto(texto, ['nit', 'celular'])).toEqual([
      { tipo: 'nit', inicio: 7, fin: 20, texto: '901.234.567‐8' },
      { tipo: 'celular', inicio: 31, fin: 43, texto: '310‐456‐7890' },
    ]);
    expect(texto.indexOf('901')).toBe(7);         // el emoji ocupa dos unidades UTF-16
  });

  it.each(['­', '‐', '‑', '‒', '–', '−', '﹣', '－'])(
    'el guion «%s» queda en su sitio del texto original', (guion) => {
      const texto = `Árbol 🌳 — NIT 901.234.567${guion}8, celular 310${guion}456${guion}7890, Calle 45 # 12${guion}30`;
      const res = buscarEnTexto(texto, ACTIVOS);
      expect(res.map((h) => h.tipo)).toEqual(['nit', 'celular', 'direccion']);
      for (const h of res) {
        expect(texto.slice(h.inicio, h.fin)).toBe(h.texto);
        expect(h.texto).toContain(guion);
      }
      expect(res[0].inicio).toBe(texto.indexOf('901'));
    });

  it('con tildes, un emoji compuesto, patrones y nombres a la vez', () => {
    const texto = 'Señora María José Gómez Peña 👩‍🦱, cédula 1.032.456.789, vive en Av. Boyacá No. 12‐34, '
      + 'correo maría.gómez@correo.com';
    const res = buscarTodo(texto, { tipos: ACTIVOS, terminos: ['maria jose gomez', 'PEÑA'] });
    // los mismos tramos que da Python, pasados a unidades UTF-16
    expect(res).toEqual([
      { tipo: 'palabra', inicio: 7, fin: 23, texto: 'María José Gómez' },
      { tipo: 'palabra', inicio: 24, fin: 28, texto: 'Peña' },
      { tipo: 'cedula', inicio: 43, fin: 56, texto: '1.032.456.789' },
      { tipo: 'direccion', inicio: 66, fin: 86, texto: 'Av. Boyacá No. 12‐34' },
      { tipo: 'correo', inicio: 95, fin: 117, texto: 'maría.gómez@correo.com' },
    ]);
    for (const h of res) expect(texto.slice(h.inicio, h.fin)).toBe(h.texto);
  });

  it('normalizar y plegar no cambian el largo', () => {
    expect(normalizar('Ñandú‐Peña')).toBe('Nandu-Pena');
    expect(plegar('ÁÉÍÓÚ Ñ')).toBe('aeiou n');
    for (const s of ['😀áb', 'İıſKÅﬁß한Σ', '­‑‒–−﹣－—', '𤋮\u{2f800}x',
      'José́ 👩‍🦱 \u{1d7ce}']) {
      expect(normalizar(s).length, s).toBe(s.length);
      expect(plegar(s).length, s).toBe(s.length);
    }
  });
});

describe('números y nombres escritos por la persona', () => {
  it('un número se encuentra con cualquier separador', () => {
    const texto = 'Cel. (310) 456-7890 y 310.456.7890 o 310 4567890; cédula 1 032 456 789';
    expect(buscarTerminos(texto, ['3104567890', '1032456789']).map((h) => [h.inicio, h.fin, h.texto])).toEqual([
      [6, 19, '310) 456-7890'], [22, 34, '310.456.7890'], [37, 48, '310 4567890'], [57, 70, '1 032 456 789']]);
  });

  it('sin tildes ni mayúsculas, palabra completa y exacta', () => {
    const texto = 'Pago a JOSÉ y a Josefina';
    expect(buscarTerminos(texto, ['jose']).map((h) => h.texto)).toEqual(['JOSÉ', 'Jose']);
    expect(buscarTerminos(texto, ['jose'], { palabraCompleta: true }).map((h) => h.texto)).toEqual(['JOSÉ']);
    expect(buscarTerminos(texto, ['JOSÉ'], { mayusculas: true }).map((h) => h.texto)).toEqual(['JOSÉ']);
    expect(buscarTerminos(texto, ['  ', ''])).toEqual([]);
  });

  it('dígitos de otras escrituras, como \\d de Python', () => {
    expect(coincidencias('cedula', 'CC ７９１２３４５６')).toEqual(['７９１２３４５６']);
    expect(validarNit('８９９９９９０６８-１')).toBe(true);
    expect(luhn('٤١١١١١١١١١١١١١١١')).toBe(true);
  });
});
