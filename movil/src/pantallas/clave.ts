import { alMostrar, estado, mostrarListo, pintarArchivoActual } from '../app';
import { motor } from '../motor/cliente';
import { $, conProgreso, interruptor, sinExtension } from '../util';

/** 0–4 según el largo y la variedad de la clave. */
function fuerza(c: string): number {
  if (!c) return 0;
  let n = 0;
  if (c.length >= 8) n++;
  if (c.length >= 12) n++;
  if (/[a-záéíóúñ]/.test(c) && /[A-ZÁÉÍÓÚÑ]/.test(c)) n++;
  if (/\d/.test(c) && /[^\p{L}\d]/u.test(c)) n++;
  else if (/\d/.test(c) || /[^\p{L}\d]/u.test(c) || /\s/.test(c)) n += c.length >= 10 ? 1 : 0;
  return Math.max(1, Math.min(4, n));
}

const TEXTOS = [
  'Usa al menos 8 caracteres. Una frase corta es fácil de recordar.',
  'Muy corta: cualquiera la adivina.',
  'Regular. Agrégale palabras o números.',
  'Buena clave.',
  'Muy buena clave.',
];

export function iniciarClave(): void {
  const c1 = $<HTMLInputElement>('#clave1');
  const c2 = $<HTMLInputElement>('#clave2');
  const imprimir = interruptor($('#sw-imprimir'));
  const copiar = interruptor($('#sw-copiar'));

  function revisar() {
    const a = c1.value;
    const b = c2.value;
    const n = fuerza(a);
    $('#medidor').dataset.n = String(n);
    $('#fuerza-txt').textContent = a.length && a.length < 8 ? TEXTOS[1] : TEXTOS[n];
    let error = '';
    if (a.includes(',')) error = 'La clave no puede tener comas.';
    else if (b && a !== b) error = 'Las dos claves no son iguales.';
    $('#clave-error').hidden = !error;
    $('#clave-error').textContent = error;
    const ok = a.length >= 4 && a === b && !error;
    $<HTMLButtonElement>('#btn-proteger').disabled = !ok;
    $('#prot-resumen').textContent = !a ? 'Escribe una clave' : !b ? 'Repite la clave' : ok ? 'Todo listo' : a.length < 4 ? 'Mínimo 4 caracteres' : 'Revisa la clave';
  }
  c1.addEventListener('input', revisar);
  c2.addEventListener('input', revisar);
  $('#ver-clave').addEventListener('click', (e) => {
    const b = e.currentTarget as HTMLElement;
    const ver = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(ver));
    b.setAttribute('aria-label', ver ? 'Ocultar la clave' : 'Mostrar la clave');
    c1.type = c2.type = ver ? 'text' : 'password';
  });

  alMostrar('proteger', {
    entrar() {
      pintarArchivoActual($('[data-p="proteger"]'));
      revisar();
    },
    salir() {
      c1.value = c2.value = '';
    },
  });

  $('#btn-proteger').addEventListener('click', async () => {
    const d = estado.doc;
    if (!d) return;
    const clave = c1.value;
    const bytes = await conProgreso('Poniendo la clave…', () => motor.proteger(d.id, clave, { imprimir: imprimir(), copiar: copiar() }));
    if (!bytes) return;
    c1.value = c2.value = '';
    await mostrarListo({
      titulo: 'PDF protegido',
      texto: 'Para abrirlo hay que escribir la clave. Cifrado AES de 256 bits.',
      nombre: `${sinExtension(d.nombre)} (con clave).pdf`,
      bytes,
      clave,
      datos: [imprimir() ? 'Se puede imprimir' : 'Sin imprimir', copiar() ? 'Se puede copiar' : 'Sin copiar'],
      nota: 'Manda la clave por otro camino (una llamada o un mensaje aparte), no junto con el PDF.',
    });
  });

  // quitar la clave
  alMostrar('quitar', {
    entrar() {
      pintarArchivoActual($('[data-p="quitar"]'));
      const d = estado.doc;
      if (!d) return;
      const txt = $('#quitar-txt');
      const btn = $<HTMLButtonElement>('#btn-quitar');
      if (d.info.conClave) {
        txt.textContent = 'Este PDF pide clave para abrirse. Como ya la escribiste, RonyPDF puede guardar una copia que abre sin clave.';
        btn.disabled = false;
      } else if (d.info.cifrado) {
        txt.textContent = 'Este PDF abre sin clave, pero tiene restricciones (por ejemplo, no deja imprimir o copiar). La copia queda sin restricciones.';
        btn.disabled = false;
      } else {
        txt.textContent = 'Este PDF no tiene clave ni restricciones: no hay nada que quitar.';
        btn.disabled = true;
      }
    },
  });
  $('#btn-quitar').addEventListener('click', async () => {
    const d = estado.doc;
    if (!d) return;
    const bytes = await conProgreso('Quitando la clave…', () => motor.quitarClave(d.id));
    if (!bytes) return;
    await mostrarListo({
      titulo: 'Clave quitada',
      texto: 'Esta copia abre sin clave y sin restricciones.',
      nombre: `${sinExtension(d.nombre).replace(/ \(con clave\)$/, '')} (sin clave).pdf`,
      bytes,
      datos: ['Sin clave', 'Sin restricciones'],
      ayuda: 'El original sigue con su clave.',
    });
  });
}
