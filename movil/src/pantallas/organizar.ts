import { alMostrar, estado, mostrarListo, pintarArchivoActual } from '../app';
import { motor } from '../motor/cliente';
import { miniPagina } from '../pagina';
import { $, conProgreso, crear, paginasTxt, sinExtension } from '../util';

interface Pag {
  pagina: number;
  giro: number;
  lienzo?: HTMLCanvasElement;
}

let orden: Pag[] = [];
let elegida = -1;
let docVisto = -1;
let turno = 0;

function cambiado(): boolean {
  return orden.length !== estado.doc?.info.paginas || orden.some((p, i) => p.pagina !== i || p.giro % 360 !== 0);
}

function pintar(): void {
  const cont = $('#rejilla-pag');
  cont.replaceChildren();
  orden.forEach((p, i) => {
    const caja = crear('span', { class: 'caja' });
    if (p.lienzo) {
      p.lienzo.style.transform = `rotate(${p.giro}deg)`;
      caja.append(p.lienzo);
    }
    const b = crear('button', { class: 'pag-org', ariaLabel: `Página ${p.pagina + 1}` }, caja, crear('span', { textContent: String(i + 1) }));
    b.setAttribute('aria-pressed', String(i === elegida));
    b.addEventListener('click', () => {
      elegida = elegida === i ? -1 : i;
      pintar();
    });
    cont.append(b);
  });
  const hay = elegida >= 0;
  $<HTMLButtonElement>('#org-izq').disabled = !hay || elegida === 0;
  $<HTMLButtonElement>('#org-der').disabled = !hay || elegida === orden.length - 1;
  $<HTMLButtonElement>('#org-girar').disabled = !hay;
  $<HTMLButtonElement>('#org-quitar').disabled = !hay || orden.length <= 1;
  const n = estado.doc?.info.paginas ?? 0;
  const quitadas = n - orden.length;
  $('#org-resumen').innerHTML = cambiado()
    ? `<b>${paginasTxt(orden.length)}</b>${quitadas ? ` · ${quitadas} quitada${quitadas > 1 ? 's' : ''}` : ''}`
    : 'Sin cambios todavía';
  $<HTMLButtonElement>('#btn-organizar').disabled = !cambiado();
}

async function cargarMiniaturas(id: number): Promise<void> {
  const yo = ++turno;
  for (const p of [...orden]) {
    if (yo !== turno) return;
    try {
      p.lienzo = await miniPagina(id, p.pagina, 96);
    } catch {
      continue;
    }
    pintar();
  }
}

export function iniciarOrganizar(): void {
  const mover = (d: number) => {
    const j = elegida + d;
    if (elegida < 0 || j < 0 || j >= orden.length) return;
    [orden[elegida], orden[j]] = [orden[j], orden[elegida]];
    elegida = j;
    pintar();
  };
  $('#org-izq').addEventListener('click', () => mover(-1));
  $('#org-der').addEventListener('click', () => mover(1));
  $('#org-girar').addEventListener('click', () => {
    if (elegida < 0) return;
    orden[elegida].giro = (orden[elegida].giro + 90) % 360;
    pintar();
  });
  $('#org-quitar').addEventListener('click', () => {
    if (elegida < 0 || orden.length <= 1) return;
    orden.splice(elegida, 1);
    elegida = Math.min(elegida, orden.length - 1);
    pintar();
  });

  alMostrar('organizar', {
    entrar() {
      pintarArchivoActual($('[data-p="organizar"]'));
      const d = estado.doc;
      if (!d) return;
      if (docVisto !== d.id) {
        docVisto = d.id;
        orden = Array.from({ length: d.info.paginas }, (_, i) => ({ pagina: i, giro: 0 }));
        elegida = -1;
        pintar();
        cargarMiniaturas(d.id);
      } else pintar();
    },
    salir() {
      turno++;
      docVisto = -1;
    },
  });

  $('#btn-organizar').addEventListener('click', async () => {
    const d = estado.doc;
    if (!d) return;
    const bytes = await conProgreso('Guardando…', () => motor.organizar(d.id, orden.map(({ pagina, giro }) => ({ pagina, giro }))));
    if (!bytes) return;
    const quitadas = d.info.paginas - orden.length;
    await mostrarListo({
      titulo: 'Páginas organizadas',
      texto: 'El PDF quedó con las páginas en el orden que elegiste.',
      nombre: `${sinExtension(d.nombre)} (organizado).pdf`,
      bytes,
      clave: d.clave,
      datos: [paginasTxt(orden.length), quitadas ? `${quitadas} quitada${quitadas > 1 ? 's' : ''}` : 'Ninguna quitada'],
    });
  });
}
