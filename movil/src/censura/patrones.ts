/**
 * Coincidencias de texto de «Censurar datos»: el porte de la parte de ronypdf/censura.py que no toca el PDF.
 *
 * Encuentra datos personales con patrones colombianos (cédulas, NIT con dígito de verificación, celulares,
 * cuentas, direcciones…) y las palabras o nombres que escribe la persona.
 *
 * Todas las posiciones (`inicio`, `fin`) son índices UTF-16 del texto ORIGINAL: la normalización cambia cada
 * carácter por otro del mismo largo, así que cada coincidencia apunta a las cajas de sus propios caracteres.
 *
 * Las expresiones se escriben igual que en Python y se traducen al construirlas (ver `traducirRegex`): así se
 * pueden comparar línea por línea con censura.py y se conserva lo que en Python es Unicode (\d, \w, \b, \s).
 */

// --------------------------------------------------------------------------
// Texto normalizado (misma longitud que el original, un carácter por carácter)
// --------------------------------------------------------------------------

// Al extraer el texto de un PDF, el guion de «901.234.567-8» o «310-456-7890» suele salir como otro carácter:
// con fuentes como Segoe UI incrustadas, MuPDF devuelve U+2010 (guion tipográfico); Word usa a veces el guion
// de no separación, la raya corta o el guion suave.  Para buscar datos cuentan todos como «-»: si no, un
// celular con guiones no se encuentra y a un NIT se le escapa el dígito de verificación.  (La raya larga
// «—» no entra: separa frases, no números.)
const GUIONES = new Set('­‐‑‒–−﹣－');

const BASE = new Map<string, string>();
const PLEGADO = new Map<string, string>();

/** Un solo carácter (un punto de código) → su letra base, con el mismo largo en UTF-16. */
function base(c: string): string {
  let r = BASE.get(c);
  if (r === undefined) {
    if (GUIONES.has(c)) {
      r = '-';
    } else {
      const d = c.normalize('NFD');
      const primero = String.fromCodePoint(d.codePointAt(0) ?? 0);
      // Python cuenta caracteres y JS unidades UTF-16.  Si la base cambia de largo (unos pocos ideogramas
      // CJK de compatibilidad), se deja el original para que las posiciones no se corran.
      r = d && primero.length === c.length ? primero : c;
    }
    BASE.set(c, r);
  }
  return r;
}

/** Quita las tildes (á → a, ñ → n) sin cambiar la longitud del texto. */
export function normalizar(texto: string): string {
  const out: string[] = [];
  for (const c of texto) out.push(base(c));
  return out.join('');
}

/** Sin tildes y en minúsculas, sin cambiar la longitud del texto. */
export function plegar(texto: string): string {
  const out: string[] = [];
  for (const c of texto) {
    let r = PLEGADO.get(c);
    if (r === undefined) {
      const b = base(c);
      const low = b.toLowerCase();
      // como en Python: solo si la minúscula es un único carácter (y aquí, además, del mismo largo)
      r = low.length === b.length && String.fromCodePoint(low.codePointAt(0) ?? 0) === low ? low : b;
      PLEGADO.set(c, r);
    }
    out.push(r);
  }
  return out.join('');
}

// --------------------------------------------------------------------------
// Expresiones de Python → JavaScript
// --------------------------------------------------------------------------

/** \w de Python (Unicode): letras, números y «_». */
const PALABRA = String.raw`\p{L}\p{N}_`;
/** \s de Python (str.isspace): no es el \s de JS (este incluye U+FEFF y no U+001C–U+001F ni U+0085). */
const ESPACIO = String.raw`\t\n\v\f\r\x1C-\x1F\x20\x85\xA0  -     　`;
/** \b y \B de Python: el \b de JS solo conoce las letras ASCII. */
const LIMITE = `(?:(?<=[${PALABRA}])(?![${PALABRA}])|(?<![${PALABRA}])(?=[${PALABRA}]))`;
const NO_LIMITE = `(?:(?<=[${PALABRA}])(?=[${PALABRA}])|(?<![${PALABRA}])(?![${PALABRA}]))`;

const CUANTIFICADOR = /\{(\d*)(?:(,)(\d*))?\}/y;

/**
 * Traduce una expresión de Python (módulo `re`, texto str) a la fuente de una RegExp de JS con la bandera `u`.
 *
 * - `verbose`: como `re.VERBOSE`, quita los espacios y los comentarios `#` que no están en una clase `[...]`.
 * - \d → \p{Nd}, \w → [\p{L}\p{N}_], \s → los espacios de Python, \b y \B con miradas alrededor: en Python
 *   son Unicode y en JS solo ASCII.
 * - `(?P<n>…)` → `(?<n>…)`, `(?P=n)` → `\k<n>`, `.` → `[^\n]`, `$` → `(?=\n?$)`, `\A` → `^`, `\Z` → `$`.
 * - Lo que Python toma como literal y la bandera `u` rechaza (`\-` o `\#` fuera de una clase, `{` o `]`
 *   sueltos) se deja como literal.
 *
 * Dentro de una clase, \W y \S quedan como los de JS (no hay forma de negar una unión dentro de `[...]`).
 */
export function traducirRegex(fuente: string, verbose = false): string {
  let out = '';
  let enClase = false;
  let i = 0;
  const n = fuente.length;
  while (i < n) {
    const c = fuente[i];
    if (c === '\\') {
      const x = fuente[i + 1] ?? '';
      i += 2;
      let clase: string | null = null;
      switch (x) {
        case 'd': clase = String.raw`\p{Nd}`; break;
        case 'D': clase = String.raw`\P{Nd}`; break;
        case 'w': clase = enClase ? PALABRA : `[${PALABRA}]`; break;
        case 'W': clase = enClase ? String.raw`\W` : `[^${PALABRA}]`; break;
        case 's': clase = enClase ? ESPACIO : `[${ESPACIO}]`; break;
        case 'S': clase = enClase ? String.raw`\S` : `[^${ESPACIO}]`; break;
      }
      if (clase !== null) {
        out += clase;
        // un «-» justo después de \d, \w o \s dentro de una clase es un guion literal
        if (enClase && fuente[i] === '-') {
          out += '\\-';
          i++;
        }
      } else if (!enClase && x === 'b') {
        out += LIMITE;
      } else if (!enClase && x === 'B') {
        out += NO_LIMITE;
      } else if (!enClase && x === 'A') {
        out += '^';
      } else if (!enClase && x === 'Z') {
        out += '$';
      } else if (x === 'U') {
        out += `\\u{${fuente.slice(i, i + 8)}}`;
        i += 8;
      } else if (x === '' || /[0-9A-Za-z]/.test(x) || '^$\\.*+?()[]{}|/'.includes(x) || (enClase && x === '-')) {
        out += '\\' + x;               // \n, \t, \x41, á, \1, \. …: significan lo mismo en los dos
      } else {
        out += x;                      // \-, \#, \ , \: … fuera de una clase: el carácter tal cual
      }
      continue;
    }
    if (enClase) {
      if (c === ']') enClase = false;
      out += c;
      i++;
      continue;
    }
    if (c === '[') {
      enClase = true;
      out += c;
      i++;
      if (fuente[i] === '^') {
        out += '^';
        i++;
      }
      if (fuente[i] === ']') {         // «[]…]»: en Python el primer «]» es literal
        out += '\\]';
        i++;
      }
      continue;
    }
    if (verbose && ' \t\n\r\v\f'.includes(c)) {
      i++;
      continue;
    }
    if (verbose && c === '#') {
      while (i < n && fuente[i] !== '\n') i++;
      continue;
    }
    if (fuente.startsWith('(?P<', i)) {
      out += '(?<';
      i += 4;
    } else if (fuente.startsWith('(?P=', i)) {
      const k = fuente.indexOf(')', i);
      const fin = k < 0 ? n : k;
      out += `\\k<${fuente.slice(i + 4, fin)}>`;
      i = fin + 1;
    } else if (fuente.startsWith('(?#', i)) {
      const k = fuente.indexOf(')', i);
      i = k < 0 ? n : k + 1;
    } else if (c === '.') {
      out += '[^\\n]';
      i++;
    } else if (c === '$') {
      out += '(?=\\n?$)';
      i++;
    } else if (c === '{') {
      CUANTIFICADOR.lastIndex = i;
      const m = CUANTIFICADOR.exec(fuente);
      if (m && (m[1] || m[2])) {
        out += m[2] ? `{${m[1] || '0'},${m[3]}}` : `{${m[1]}}`;
        i += m[0].length;
      } else {
        out += '\\{';
        i++;
      }
    } else if (c === '}' || c === ']') {
      out += '\\' + c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const py = traducirRegex;

const ES_ESPACIO = new RegExp(`^[${ESPACIO}]$`, 'u');
const BORDES = new RegExp(`^[${ESPACIO}]+|[${ESPACIO}]+$`, 'gu');
const ESPACIOS = new RegExp(`[${ESPACIO}]+`, 'u');
const NO_DIGITO = /\P{Nd}/gu;
const ES_DIGITO = /^\p{Nd}$/u;

/** str.isspace() de Python, para un solo carácter. */
function esEspacio(c: string): boolean {
  return ES_ESPACIO.test(c);
}

/** str.strip() de Python. */
function recortar(texto: string): string {
  return texto.replace(BORDES, '');
}

/** str.split() de Python (sin argumentos). */
function partir(texto: string): string[] {
  return texto.split(ESPACIOS).filter((p) => p !== '');
}

/** Largo en caracteres (puntos de código), como len() de Python. */
function largo(texto: string): number {
  return [...texto].length;
}

/** Los dígitos del texto (también los de otras escrituras, como \d de Python). */
export function digitos(texto: string): string {
  return texto.replace(NO_DIGITO, '');
}

/** int() de un dígito: los dígitos Unicode vienen en tramos seguidos de 0 a 9. */
function valorDigito(c: string): number {
  const cp = c.codePointAt(0) ?? 0;
  if (cp >= 0x30 && cp <= 0x39) return cp - 0x30;
  let inicio = cp;
  while (inicio > 0 && ES_DIGITO.test(String.fromCodePoint(inicio - 1))) inicio--;
  return (cp - inicio) % 10;
}

function escapar(texto: string): string {
  return texto.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

// --------------------------------------------------------------------------
// Validaciones
// --------------------------------------------------------------------------

const PESOS_NIT = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];

/** Dígito de verificación de un NIT (algoritmo de la DIAN). */
export function digitoVerificacion(numero: string): number {
  const num = [...digitos(numero)].reverse();
  let s = 0;
  for (let k = 0; k < Math.min(num.length, PESOS_NIT.length); k++) s += valorDigito(num[k]) * PESOS_NIT[k];
  const r = s % 11;
  return r < 2 ? r : 11 - r;
}

/** ¿El NIT trae un dígito de verificación correcto?  Acepta «899.999.068-1» o «8999990681». */
export function validarNit(texto: string): boolean {
  texto = recortar(texto);
  let num: string;
  let dv: string;
  const k = texto.lastIndexOf('-');
  if (k >= 0) {
    num = digitos(texto.slice(0, k));
    dv = digitos(texto.slice(k + 1));
  } else {
    const todo = [...digitos(texto)];
    num = todo.slice(0, -1).join('');
    dv = todo.slice(-1).join('');
  }
  const n = largo(num);
  if (largo(dv) !== 1 || !(n >= 5 && n <= PESOS_NIT.length)) return false;
  return digitoVerificacion(num) === valorDigito(dv);
}

/** Algoritmo de Luhn (números de tarjeta). */
export function luhn(texto: string): boolean {
  const d = [...digitos(texto)];
  if (d.length < 2) return false;
  let total = 0;
  d.reverse().forEach((c, k) => {
    let n = valorDigito(c);
    if (k % 2) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    total += n;
  });
  return total % 10 === 0;
}

function validarCedula(t: string): boolean {
  const n = largo(digitos(t));
  return n >= 6 && n <= 10;
}

const EMPIEZA_CON_NIT = new RegExp('^' + py(String.raw`\s*nit\b`), 'iu');

function validarNitCoincidencia(t: string): boolean {
  // Con la palabra NIT delante basta el formato; sin ella exige un dígito de verificación válido.
  if (EMPIEZA_CON_NIT.test(t)) return true;
  return t.includes('-') && largo(digitos(t)) === 10 && validarNit(t);
}

function validarTarjeta(t: string): boolean {
  const d = [...digitos(t)];
  return d.length >= 13 && d.length <= 19 && '23456'.includes(d[0]) && luhn(d.join(''));
}

// --------------------------------------------------------------------------
// Patrones colombianos
// --------------------------------------------------------------------------

export type Tipo =
  | 'cedula' | 'nit' | 'celular' | 'telefono' | 'correo' | 'cuenta' | 'tarjeta' | 'direccion' | 'placa' | 'fecha';

/** Lo que puede ser un hallazgo de texto: un patrón, una palabra escrita o una expresión personalizada. */
export type Categoria = Tipo | 'palabra' | 'regex';

export interface Patron {
  tipo: Tipo;
  nombre: string;
  ejemplo: string;
  regex: RegExp;
  grupo: 0 | 'dato';                   // grupo que se censura (0 = toda la coincidencia)
  validar?: (t: string) => boolean;    // recibe toda la coincidencia (ya normalizada)
  activo: boolean;                     // marcado por defecto
  regexOcr?: RegExp;                   // variante más tolerante para el texto leído con OCR
}

/** re.IGNORECASE | re.VERBOSE; la «d» da la posición de los grupos. */
const X = (fuente: string): RegExp => new RegExp(py(fuente, true), 'dgiu');

const CONECTOR = String.raw`(?:\s*(?:numero|num|nro|no|n[°º]|[#])\.?)?\s*:?\s*`;

const CEDULA = String.raw`
(?:
    (?<![a-z0-9])(?:c[ .]{0,2}c|t[ .]{0,2}i|c[ .]{0,2}e)(?![a-z0-9])\.?
  | \bcedula(?:\s+de\s+(?:ciudadania|extranjeria))?
  | \btarjeta\s+de\s+identidad
  | \bdocumento(?:\s+de\s+identi(?:dad|ficacion))?
  | \bidentificacion
  | \bnuip
  | \bregistro\s+civil
)
` + CONECTOR + String.raw`
(?P<dato>\d{1,3}(?:[.,]\d{3}){1,3}|\d{6,10})(?!\d)(?![.,]\d)
`;

const NIT = String.raw`
(?:(?P<pre>\bnit\b\.?` + CONECTOR + String.raw`))?
(?<![\d.,])(?P<dato>\d{2,3}\.?\d{3}\.?\d{3}(?:\s?-\s?\d)?)(?!\d)(?![.,]\d)
`;

const INDICATIVO = String.raw`(?:(?:\+|00)\s?57[\s.-]?|\(\s?\+?57\s?\)\s?|\b57[\s.-])?`;

const CELULAR = String.raw`(?<![\d+])` + INDICATIVO + String.raw`
(?:\(\s?)?3[0-5]\d(?:\s?\))?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)
`;

const TELEFONO = String.raw`(?<![\d+])` + INDICATIVO + String.raw`
(?:\(\s?60[1-8]\s?\)|60[1-8])[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)
`;

const CORREO = String.raw`(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?![\w-])`;

const CUENTA = String.raw`
(?:
    \bcuenta(?:\s+(?:de\s+)?(?:ahorros?|corriente|bancaria|nomina))?
  | \bcta\b\.?(?:\s+(?:de\s+)?(?:ahorros?|corriente|cte\b\.?))?
  | \b(?:ahorros|corriente)\b
)
` + CONECTOR + String.raw`
(?P<dato>\d(?:[ -]?\d){7,19})(?!\d)
`;

const TARJETA = String.raw`(?<![\d.,])(?:\d[ -]?){12,18}\d(?!\d)(?![.,]\d)`;

const LETRA = String.raw`(?:\s?[a-z](?![a-z]))`;
const TIPOS_VIA = String.raw`avenida\s+(?:calle|carrera|cra|kr)|av\.?\s*(?:calle|carrera|cra|kra|kr|cl|cll)`
  + String.raw`|calle|cll|cl|carrera|cra|kra|kr|cr|ak|ac|avenida|av|diagonal|diag|dg`
  + String.raw`|transversal|transv|trans|tv|tr|circular|circ|autopista`;
const CARDINAL = String.raw`(?:\s+(?:sur|norte|este|oeste)\b)`;

function plantillaDireccion(separador: string): string {
  return String.raw`
\b(?:
    (?:${TIPOS_VIA})\.?(?![a-z])\s*\d{1,3}${LETRA}?(?:\s?bis\b${LETRA}?)?${CARDINAL}?
  | (?:avenida|av|autopista)\.?\s+(?:(?:el|la|los|las)\s+)?[a-z]{3,}(?:\s+(?:de\s+|del\s+)?[a-z]{3,}){0,2}
)
\s*${separador}\s*
\d{1,3}${LETRA}?(?:\s?bis\b)?${LETRA}?\s*[-–]\s*\d{1,3}(?:\s?[a-z](?![a-z\d]))?(?!\d)
${CARDINAL}?
(?:\s*,?\s*(?:apto|apartamento|apt|int|interior|casa|torre|bloque|of|oficina|local|piso)\.?\s*\d{1,4}${LETRA}?)*
`;
}

const DIRECCION = plantillaDireccion(String.raw`(?:[#]|no\b\.?|n[°º]\.?|numero|nro\.?)`);
// En páginas escaneadas, Tesseract suele leer el signo «#» como «++», «+», «*» o «H».
const DIRECCION_OCR = plantillaDireccion(String.raw`(?:[#+*]{1,2}|h\b|no\b\.?|n[°º]\.?|numero|nro\.?)`);

const PLACA = String.raw`(?<![A-Za-z0-9])[A-Z]{3}[ -]?\d{2}[0-9A-Z](?![A-Za-z0-9])(?![.,]\d)`;
// Siglas que van seguidas de números y no son placas: «NIT 899.999…», «COP 500», «LEY 158»…
const NO_PLACA = new Set(['NIT', 'COP', 'USD', 'EUR', 'LEY', 'IVA', 'RUT', 'PBX', 'TEL', 'CEL', 'ART', 'DEC', 'REF',
  'NUM', 'NRO', 'FAX', 'EXT', 'COD', 'RES', 'CAP', 'PAG', 'TAB', 'FIG', 'ISO', 'NTC', 'DIR', 'APT', 'INT']);

function validarPlaca(t: string): boolean {
  return !NO_PLACA.has(t.slice(0, 3).toUpperCase());
}

const FECHA = String.raw`(?<!\d)(?:0?[1-9]|[12]\d|3[01])[/.-](?:0?[1-9]|1[0-2])[/.-](?:19|20)\d{2}(?!\d)`;

/** Los patrones, en el orden de la tabla de Python. */
export const PATRONES: Record<Tipo, Patron> = {
  cedula: { tipo: 'cedula', nombre: 'Cédulas y documentos de identidad', ejemplo: 'C.C. 1.032.456.789',
    regex: X(CEDULA), grupo: 'dato', validar: validarCedula, activo: true },
  nit: { tipo: 'nit', nombre: 'NIT', ejemplo: 'NIT 899.999.068-1',
    regex: X(NIT), grupo: 'dato', validar: validarNitCoincidencia, activo: true },
  celular: { tipo: 'celular', nombre: 'Celulares', ejemplo: '+57 310 456 7890',
    regex: X(CELULAR), grupo: 0, activo: true },
  telefono: { tipo: 'telefono', nombre: 'Teléfonos fijos', ejemplo: '(601) 345 6789',
    regex: X(TELEFONO), grupo: 0, activo: true },
  correo: { tipo: 'correo', nombre: 'Correos electrónicos', ejemplo: 'nombre@correo.com',
    regex: new RegExp(py(CORREO), 'dgiu'), grupo: 0, activo: true },
  cuenta: { tipo: 'cuenta', nombre: 'Cuentas bancarias', ejemplo: 'Cuenta de ahorros 0123-4567-8901',
    regex: X(CUENTA), grupo: 'dato', activo: true },
  tarjeta: { tipo: 'tarjeta', nombre: 'Tarjetas de crédito o débito', ejemplo: '4111 1111 1111 1111',
    regex: X(TARJETA), grupo: 0, validar: validarTarjeta, activo: true },
  direccion: { tipo: 'direccion', nombre: 'Direcciones', ejemplo: 'Calle 45 # 12-30 Sur',
    regex: X(DIRECCION), grupo: 0, activo: true, regexOcr: X(DIRECCION_OCR) },
  placa: { tipo: 'placa', nombre: 'Placas de vehículos', ejemplo: 'ABC123 o ABC12D',
    regex: new RegExp(py(PLACA), 'dgu'), grupo: 0, validar: validarPlaca, activo: false },
  fecha: { tipo: 'fecha', nombre: 'Fechas', ejemplo: '15/03/1985',
    regex: new RegExp(py(FECHA), 'dgu'), grupo: 0, activo: false },
};

/** Los tipos en el orden de la tabla. */
export const TIPOS = Object.keys(PATRONES) as Tipo[];

/** Nombre de cada tipo para mostrar. */
export const NOMBRES = Object.fromEntries(TIPOS.map((t) => [t, PATRONES[t].nombre])) as Record<Tipo, string>;

export const NOMBRES_CATEGORIA: Record<Categoria | 'falsa' | 'manual', string> = {
  ...NOMBRES,
  palabra: 'Palabras y nombres', regex: 'Expresión personalizada',
  falsa: 'Recuadros que no borraban el texto', manual: 'Zonas marcadas a mano',
};

function patron(tipo: string): Patron {
  const p = Object.hasOwn(PATRONES, tipo) ? PATRONES[tipo as Tipo] : undefined;
  if (!p) throw new Error(`patrón desconocido: ${tipo}`);
  return p;
}

/** Tramos [inicio, fin) que el patrón censuraría en el texto ya normalizado. */
function* spansPatron(pat: Patron, norm: string, ocr = false): Generator<[number, number]> {
  const regex = new RegExp(ocr && pat.regexOcr ? pat.regexOcr : pat.regex);    // copia nueva: lastIndex en 0
  for (const m of norm.matchAll(regex)) {
    if (pat.validar && !pat.validar(m[0])) continue;
    const [s, e] = pat.grupo === 0 ? [m.index, m.index + m[0].length] : (m.indices?.groups?.[pat.grupo] ?? [-1, -1]);
    if (s >= 0 && s < e) yield [s, e];
  }
}

/**
 * Lo que el patrón `tipo` censuraría en `texto` (útil para revisar y para las pruebas).
 *
 * `ocr`: como si el texto viniera del reconocimiento de una página escaneada.
 */
export function coincidencias(tipo: Tipo, texto: string, opciones: { ocr?: boolean } = {}): string[] {
  const pat = patron(tipo);
  return [...spansPatron(pat, normalizar(texto), opciones.ocr)].map(([s, e]) => texto.slice(s, e));
}

// --------------------------------------------------------------------------
// Palabras, nombres y expresiones que escribe la persona
// --------------------------------------------------------------------------

const SEP_NUM = py(String.raw`[\s.,\-/()+]{0,2}`);
const ES_NUMERO = new RegExp('^' + py(String.raw`[\d\s.,\-/()+]+`) + '$', 'u');

/** ¿Es un número (cédula, cuenta, celular…) de al menos 5 dígitos, con o sin separadores? */
export function esNumero(texto: string): boolean {
  return largo(digitos(texto)) >= 5 && ES_NUMERO.test(recortar(texto));
}

/**
 * Un número (cédula, cuenta, celular…) escrito con o sin puntos, espacios, guiones o paréntesis.
 * Devuelve la fuente de una expresión para la bandera `u`, o `null` si no es un número.
 */
export function regexNumero(texto: string): string | null {
  if (!esNumero(texto)) return null;
  return py(String.raw`(?<!\d)`) + [...digitos(texto)].join(SEP_NUM) + py(String.raw`(?!\d)`);
}

/**
 * Expresión para buscar una palabra o un nombre (los espacios valen también como salto de renglón).
 *
 * Sin `exacta` se busca en el texto plegado (`plegar`): sin tildes y en minúsculas.  Con `completa` no se
 * encuentra dentro de otra palabra («ana» no sale en «Mariana»).
 */
export function regexPalabra(termino: string, completa = false, exacta = false): RegExp | null {
  termino = recortar(termino);
  if (!termino) return null;
  const num = regexNumero(termino);
  if (num) return new RegExp(num, 'gu');
  const b = exacta ? termino : plegar(termino);
  let fuente = partir(b).map(escapar).join(py(String.raw`\s+`));
  if (completa) fuente = py(String.raw`(?<!\w)`) + fuente + py(String.raw`(?!\w)`);
  return new RegExp(fuente, 'gu');
}

/**
 * Compila una expresión escrita por la persona (con la sintaxis de Python, como en la versión de escritorio).
 * Sin `mayusculas` no distingue mayúsculas de minúsculas.
 */
export function compilarRegex(texto: string, mayusculas = false): RegExp {
  try {
    return new RegExp(py(texto), mayusculas ? 'gu' : 'giu');
  } catch (exc) {
    const msg = exc instanceof Error ? exc.message : String(exc);
    // V8: «Invalid regular expression: /fuente traducida/banderas: motivo»; solo interesa el motivo
    throw new Error(`La expresión no es válida: ${msg.slice(msg.lastIndexOf(': ') + 2)}`);
  }
}

// --------------------------------------------------------------------------
// Hallazgos
// --------------------------------------------------------------------------

/** Un dato encontrado: `inicio` y `fin` son índices UTF-16 del texto original; `texto` es ese tramo. */
export interface Hallazgo<C extends Categoria = Tipo | 'palabra'> {
  tipo: C;
  inicio: number;
  fin: number;
  texto: string;
}

export interface OpcionesBusqueda {
  /** Patrones que se buscan.  Si dos coincidencias empiezan igual y miden lo mismo, gana el que va primero. */
  tipos?: Iterable<Tipo>;
  /** Palabras o nombres (uno por elemento); los números aceptan cualquier separador. */
  terminos?: readonly string[];
  /** Expresiones personalizadas, con la sintaxis de Python (ver `compilarRegex`). */
  regex?: string | readonly string[];
  /** Texto leído con OCR: las direcciones aceptan «++», «+», «*» o «H» en lugar de «#». */
  ocr?: boolean;
  /** Las palabras respetan mayúsculas y tildes, y las expresiones, mayúsculas. */
  mayusculas?: boolean;
  /** Las palabras no se buscan dentro de otras palabras. */
  palabraCompleta?: boolean;
}

interface Candidato {
  s: number;
  e: number;
  prio: number;
  cat: Categoria;
}

/**
 * Patrones, palabras y expresiones a la vez, con los solapes resueltos como en Python (`_tramos`): se ordena
 * por inicio, luego la más larga y luego la prioridad (patrones en el orden dado, palabras, expresiones); se
 * descarta lo que ya cubre una coincidencia anterior y se recortan los espacios de los bordes.
 */
export function buscarTodo(texto: string, opciones: OpcionesBusqueda = {}): Hallazgo<Categoria>[] {
  const { tipos = [], terminos = [], ocr = false, mayusculas = false, palabraCompleta = false } = opciones;
  const regex = typeof opciones.regex === 'string' ? [opciones.regex] : (opciones.regex ?? []);
  const pats = [...tipos].map(patron);
  const palabras = terminos.map((t) => regexPalabra(t, palabraCompleta, mayusculas))
    .filter((w): w is RegExp => w !== null);
  const regexes = regex.filter((r) => r && recortar(r)).map((r) => compilarRegex(r, mayusculas));

  const cand: Candidato[] = [];
  if (pats.length) {
    const norm = normalizar(texto);
    pats.forEach((pat, prio) => {
      for (const [s, e] of spansPatron(pat, norm, ocr)) cand.push({ s, e, prio, cat: pat.tipo });
    });
  }
  if (palabras.length) {
    const donde = mayusculas ? texto : plegar(texto);
    for (const w of palabras) {
      for (const m of donde.matchAll(new RegExp(w))) {
        if (m[0].length > 0) cand.push({ s: m.index, e: m.index + m[0].length, prio: 100, cat: 'palabra' });
      }
    }
  }
  for (const rx of regexes) {
    for (const m of texto.matchAll(new RegExp(rx))) {
      if (m[0].length > 0) cand.push({ s: m.index, e: m.index + m[0].length, prio: 200, cat: 'regex' });
    }
  }

  cand.sort((a, b) => a.s - b.s || (b.e - b.s) - (a.e - a.s) || a.prio - b.prio);
  const out: Hallazgo<Categoria>[] = [];
  let fin = -1;
  for (const c of cand) {
    let { s, e } = c;
    if (e <= fin) continue;           // ya cubierto por una coincidencia anterior
    // recorta espacios y saltos de los bordes
    while (s < e && esEspacio(texto[s])) s++;
    while (e > s && esEspacio(texto[e - 1])) e--;
    if (e > s) {
      out.push({ tipo: c.cat, inicio: s, fin: e, texto: texto.slice(s, e) });
      fin = Math.max(fin, e);
    }
  }
  return out;
}

/** Cada coincidencia de los tipos elegidos en `texto`, ordenadas por inicio y sin solapes repetidos. */
export function buscarEnTexto(texto: string, tipos: Iterable<Tipo>,
  opciones: { ocr?: boolean } = {}): Hallazgo<Tipo>[] {
  return buscarTodo(texto, { tipos, ocr: opciones.ocr }) as Hallazgo<Tipo>[];
}

/**
 * Los nombres o palabras que escribió la persona (uno por elemento): los números aceptan cualquier separador
 * y las palabras no distinguen tildes ni mayúsculas (salvo con `mayusculas`).
 */
export function buscarTerminos(texto: string, terminos: readonly string[],
  opciones: { mayusculas?: boolean; palabraCompleta?: boolean } = {}): Hallazgo<'palabra'>[] {
  return buscarTodo(texto, { terminos, ...opciones }) as Hallazgo<'palabra'>[];
}
