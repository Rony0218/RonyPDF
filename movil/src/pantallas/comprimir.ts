import { alMostrar, estado, mostrarListo, pintarArchivoActual } from '../app';
import { motor } from '../motor/cliente';
import type { Perfil, ResultadoComprimir } from '../motor/operaciones';
import { $, $$, avisar, conProgreso, interruptor, radios, sinExtension, tamano } from '../util';

const LIMITE = 2 * 1024 * 1024;
let cache = new Map<string, ResultadoComprimir>();
let docCache = -1;
let turno = 0;

const clave = (p: Perfil, ocultos: boolean) => `${p}:${ocultos}`;

export function iniciarComprimir(): void {
  const perfil = radios($('#perfiles'), 'perfil', () => pintarPeso());
  const ocultos = interruptor($('#sw-ocultos'), () => calcularTodo());

  function pintarPeso() {
    const d = estado.doc;
    if (!d) return;
    const r = cache.get(clave(perfil() as Perfil, ocultos()));
    $('#antes-txt').textContent = tamano(d.bytes.length);
    $('#despues-txt').textContent = r ? tamano(r.despues) : '…';
    $('#despues-rel').style.width = r ? `${Math.max(2, (r.despues / r.antes) * 100)}%` : '0';
    const res = $('#comp-resumen');
    if (!r) res.textContent = 'Calculando el peso…';
    else if (r.sinCambio) res.textContent = 'Este PDF ya está liviano.';
    else res.innerHTML = `<b>${Math.round((1 - r.despues / r.antes) * 100)} % menos</b> · queda en ${tamano(r.despues)}`;
    for (const b of $$<HTMLElement>('#perfiles [data-perfil]')) {
      const x = cache.get(clave(b.dataset.perfil as Perfil, ocultos()));
      $('.peso', b).textContent = x ? `${x.sinCambio ? '' : '≈ '}${tamano(x.despues)}` : '…';
    }
  }

  async function calcularTodo() {
    const d = estado.doc;
    if (!d) return;
    const yo = ++turno;
    pintarPeso();
    const orden: Perfil[] = [perfil() as Perfil, ...(['whatsapp', 'correo', 'imprimir'] as Perfil[]).filter((p) => p !== perfil())];
    const ocu = ocultos();
    for (const p of orden) {
      if (yo !== turno || estado.doc?.id !== d.id) return;
      if (cache.has(clave(p, ocu))) continue;
      try {
        const r = await motor.comprimir(d.id, p, { quitarOcultos: ocu });
        if (yo !== turno || estado.doc?.id !== d.id) return;
        cache.set(clave(p, ocu), r);
        pintarPeso();
      } catch (e) {
        console.error(e);
        return;
      }
    }
  }

  alMostrar('comprimir', {
    entrar() {
      pintarArchivoActual($('[data-p="comprimir"]'));
      const d = estado.doc;
      if (!d) return;
      if (docCache !== d.id) {
        cache = new Map();
        docCache = d.id;
      }
      // sugerencia: si ya pesa menos de 2 MB, para correo; si no, WhatsApp
      calcularTodo();
    },
    salir() {
      turno++;
    },
  });

  $('#btn-comprimir').addEventListener('click', async () => {
    const d = estado.doc;
    if (!d) return;
    const p = perfil() as Perfil;
    const ocu = ocultos();
    let r = cache.get(clave(p, ocu));
    if (!r) {
      turno++;
      r = await conProgreso('Comprimiendo…', () => motor.comprimir(d.id, p, { quitarOcultos: ocu }), 'Las fotos grandes tardan un poco.');
      if (!r) return;
      cache.set(clave(p, ocu), r);
    }
    if (r.sinCambio) {
      avisar('Este PDF ya está liviano: no se pudo bajar más sin dañarlo.');
      return;
    }
    const menos = Math.round((1 - r.despues / r.antes) * 100);
    const destino = { whatsapp: 'Ya se puede mandar por WhatsApp.', correo: 'Listo para adjuntarlo a un correo.', imprimir: 'Listo para imprimir.' }[p];
    await mostrarListo({
      titulo: 'PDF comprimido',
      texto: p === 'whatsapp' && r.despues > LIMITE ? 'Quedó más liviano, pero todavía pasa de 2 MB.' : destino,
      nombre: `${sinExtension(d.nombre)} (comprimido).pdf`,
      bytes: r.bytes,
      clave: d.clave,
      datos: [`Antes ${tamano(r.antes)}`, `${menos} % menos`],
      nota: p === 'whatsapp' && r.despues > LIMITE ? 'WhatsApp igual lo deja enviar como documento. Si necesitas que pese menos, divide el PDF o quita páginas con «Organizar páginas».' : undefined,
    });
  });
}
