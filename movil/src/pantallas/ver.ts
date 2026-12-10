import { alMostrar, compartir, estado } from '../app';
import { motor } from '../motor/cliente';
import type { Rect } from '../motor/operaciones';
import { colocar, marcoPagina, pintar, type PaginaDibujada } from '../pagina';
import { $, crear } from '../util';

let paginas: PaginaDibujada[] = [];
let pintadas = new Set<number>();
let observador: IntersectionObserver | null = null;
let docVisto = -1;
let resultados: { pagina: number; rects: Rect[] }[] = [];
let actual = -1;

function pintarResaltados(): void {
  paginas.forEach((p) => p.capa.replaceChildren());
  resultados.forEach((r, k) => {
    const p = paginas[r.pagina];
    if (!p) return;
    for (const rect of r.rects) {
      const el = colocar(crear('span', { class: 'resaltado' }), [rect[0] - 1, rect[1] - 1, rect[2] + 1, rect[3] + 1], p);
      if (k === actual) el.classList.add('actual');
      p.capa.append(el);
    }
  });
}

function irA(k: number): void {
  if (!resultados.length) return;
  actual = (k + resultados.length) % resultados.length;
  $('#ver-cuenta').textContent = `${actual + 1} de ${resultados.length}`;
  pintarResaltados();
  const el = paginas[resultados[actual].pagina]?.capa.querySelector('.actual');
  el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

let espera = 0;
async function buscar(): Promise<void> {
  const d = estado.doc;
  const q = $<HTMLInputElement>('#ver-q').value.trim();
  if (!d) return;
  if (q.length < 2) {
    resultados = [];
    actual = -1;
    $('#ver-cuenta').textContent = '';
  } else {
    resultados = await motor.buscarPalabra(d.id, q);
    actual = -1;
    $('#ver-cuenta').textContent = resultados.length ? `${resultados.length}` : 'Sin resultados';
  }
  $<HTMLButtonElement>('#ver-ant').disabled = resultados.length < 1;
  $<HTMLButtonElement>('#ver-sig').disabled = resultados.length < 1;
  pintarResaltados();
  if (resultados.length) irA(0);
}

export function iniciarVer(): void {
  const q = $<HTMLInputElement>('#ver-q');
  q.addEventListener('input', () => {
    clearTimeout(espera);
    espera = window.setTimeout(buscar, 350);
  });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (resultados.length) irA(actual + 1);
      else buscar();
    }
  });
  $('#ver-sig').addEventListener('click', () => irA(actual + 1));
  $('#ver-ant').addEventListener('click', () => irA(actual - 1));
  $('#ver-compartir').addEventListener('click', () => {
    const d = estado.doc;
    if (d) compartir(d.bytes, d.nombre);
  });

  alMostrar('ver', {
    entrar() {
      const d = estado.doc;
      if (!d) return;
      $('#ver-titulo').textContent = d.nombre;
      if (docVisto === d.id) return;
      docVisto = d.id;
      q.value = '';
      resultados = [];
      $('#ver-cuenta').textContent = '';
      const cont = $('#ver-paginas');
      cont.replaceChildren();
      observador?.disconnect();
      pintadas = new Set();
      paginas = d.info.tamanos.map((t) => marcoPagina(t));
      observador = new IntersectionObserver(
        (entradas) => {
          for (const e of entradas) {
            const i = Number((e.target as HTMLElement).dataset.i);
            if (e.isIntersecting && !pintadas.has(i)) {
              pintadas.add(i);
              pintar(d.id, i, paginas[i]).catch(() => pintadas.delete(i));
            }
          }
        },
        { root: cont, rootMargin: '600px 0px' },
      );
      paginas.forEach((p, i) => {
        p.el.dataset.i = String(i);
        cont.append(p.el, crear('span', { class: 'num-pag', textContent: `${i + 1} / ${paginas.length}` }));
        observador!.observe(p.el);
      });
    },
  });
}
