// Visor de PDF: páginas seguidas, zoom con dos dedos, miniaturas e índice, enlaces, búsqueda y modo noche.
// Solo se dibujan las páginas que están cerca de la pantalla, y se sueltan las que quedan lejos, para que
// un PDF de cientos de páginas no se coma la memoria del celular.
import { alMostrar, compartir, descargar, estado, ir, type DocAbierto } from '../app';
import { motor } from '../motor/cliente';
import type { EntradaIndice, Rect } from '../motor/operaciones';
import { colocar, marcoPagina, pintar, type PaginaDibujada } from '../pagina';
import { $, $$, avisar, crear, interruptor, paginasTxt, segmentado } from '../util';

const ZOOM_MAX = 4;
const ZOOM_DOBLE_TOQUE = 2.5;
const CLAVE_LEIDAS = 'ronypdf.paginaLeida';
const CLAVE_NOCHE = 'ronypdf.modoNoche';

let pant: HTMLElement;
let cab: HTMLElement;
let cont: HTMLElement;
let hoja: HTMLElement;

let docVisto = -1;
let paginas: PaginaDibujada[] = [];
/** ancho (px CSS) con que se dibujó cada página; si no está, la página está sin dibujar */
let resolucion = new Map<number, number>();
let pidiendo = new Set<number>();
let conEnlaces = new Set<number>();
/** páginas cerca de lo que se ve */
const cerca = new Set<number>();
let obsCerca: IntersectionObserver | null = null;
let obsLejos: IntersectionObserver | null = null;

let zoom = 1;
let actual = 0;
let lectura = false;
let animando = false;
let gesto: { z0: number; d0: number; ancla: Ancla } | null = null;

// ---------------------------------------------------------------------------
// Dibujar las páginas
// ---------------------------------------------------------------------------

async function asegurar(i: number): Promise<void> {
  const d = estado.doc;
  const p = paginas[i];
  if (!d || !p || d.id !== docVisto || pidiendo.has(i)) return;
  const ancho = p.el.clientWidth;
  if (!ancho) return;
  const ya = resolucion.get(i) ?? 0;
  if (ya >= ancho * 0.9 && ya <= ancho * 1.7) return;
  const enCurso = pidiendo;
  const anchos = resolucion;
  enCurso.add(i);
  try {
    await pintar(d.id, i, p, ancho);
    anchos.set(i, ancho);
  } catch {
    return; // se intenta otra vez cuando la página vuelva a acercarse
  } finally {
    enCurso.delete(i);
  }
  if (d.id !== docVisto) return;
  if (!conEnlaces.has(i)) void ponerEnlaces(i);
  // si mientras se dibujaba cambió el zoom, se mira otra vez
  if (cerca.has(i) && !gesto && !animando) {
    const w = p.el.clientWidth;
    if (w && Math.abs(w - ancho) / ancho > 0.1) void asegurar(i);
  }
}

/** Suelta el dibujo de una página lejana (el marco queda con su tamaño). */
function liberar(i: number): void {
  const p = paginas[i];
  if (!p || !resolucion.has(i) || pidiendo.has(i)) return;
  p.canvas.width = 0;
  p.canvas.height = 0;
  resolucion.delete(i);
}

let esperaNitidez = 0;
/** Cuando el zoom se queda quieto, vuelve a dibujar nítidas las páginas que se ven. */
function programarNitidez(): void {
  clearTimeout(esperaNitidez);
  esperaNitidez = window.setTimeout(() => {
    if (gesto || animando) return programarNitidez();
    for (const i of cerca) void asegurar(i);
  }, 180);
}

async function ponerEnlaces(i: number): Promise<void> {
  const d = estado.doc;
  if (!d) return;
  conEnlaces.add(i);
  let lista;
  try {
    lista = await motor.enlaces(d.id, i);
  } catch {
    return;
  }
  const p = paginas[i];
  if (d.id !== docVisto || !p || !lista.length) return;
  const capa = crear('div', { class: 'capa-enlaces' });
  for (const e of lista) {
    const a = crear('a');
    if (e.pagina !== undefined) {
      const destino = e.pagina;
      a.href = '#';
      a.setAttribute('aria-label', `Ir a la página ${destino + 1}`);
      a.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        irAPagina(destino);
      });
    } else if (e.uri) {
      a.href = e.uri;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.setAttribute('aria-label', `Abrir ${e.uri}`);
      a.addEventListener('click', (ev) => ev.stopPropagation());
    }
    capa.append(colocar(a, e.rect, p));
  }
  p.el.append(capa);
}

// ---------------------------------------------------------------------------
// Zoom: dos dedos, doble toque y Ctrl + rueda
// ---------------------------------------------------------------------------

/** Un punto fijo de una página, para que el zoom crezca alrededor de los dedos. */
interface Ancla {
  i: number;
  fx: number;
  fy: number;
}

/** La página que ocupa la altura `y` (coordenadas de la pantalla), o la más cercana. */
function paginaEn(y: number): number {
  const yHoja = y - hoja.getBoundingClientRect().top;
  let lo = 0;
  let hi = paginas.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (paginas[m].el.offsetTop <= yHoja) lo = m;
    else hi = m - 1;
  }
  return lo;
}

function anclaEn(x: number, y: number): Ancla {
  const i = paginaEn(y);
  const r = paginas[i].el.getBoundingClientRect();
  return { i, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height };
}

function ponerZoom(z: number, ancla: Ancla, x: number, y: number): void {
  zoom = Math.min(ZOOM_MAX, Math.max(1, z));
  if (zoom < 1.02) zoom = 1;
  hoja.style.width = `${zoom * 100}%`;
  const r = paginas[ancla.i].el.getBoundingClientRect();
  cont.scrollLeft += r.left + ancla.fx * r.width - x;
  cont.scrollTop += r.top + ancla.fy * r.height - y;
  pintarChip();
  programarNitidez();
}

let animacion = 0;
function animarZoom(destino: number, x: number, y: number): void {
  if (!paginas.length) return;
  const ancla = anclaEn(x, y);
  const z0 = zoom;
  const dur = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240;
  const esta = ++animacion;
  let t0 = -1;
  animando = true;
  const paso = (t: number) => {
    if (esta !== animacion) return; // la cortó un pellizco u otra animación
    if (t0 < 0) t0 = t; // el reloj de requestAnimationFrame puede ir antes que performance.now()
    const k = dur ? Math.min(1, Math.max(0, (t - t0) / dur)) : 1;
    ponerZoom(z0 + (destino - z0) * (1 - (1 - k) ** 3), ancla, x, y);
    if (k < 1) requestAnimationFrame(paso);
    else {
      animando = false;
      programarNitidez();
    }
  };
  requestAnimationFrame(paso);
}

function cortarAnimacion(): void {
  animacion++;
  animando = false;
}

function centroDeLaVista(): [number, number] {
  const r = cont.getBoundingClientRect();
  const arriba = lectura ? 0 : cab.offsetHeight;
  return [r.left + r.width / 2, r.top + arriba + (r.height - arriba) / 2];
}

function iniciarGestos(): void {
  const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const medio = (t: TouchList): [number, number] => [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];
  let cuadro = 0;
  let ultimo: { z: number; x: number; y: number } | null = null;

  cont.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 2 || !paginas.length) return;
      cortarAnimacion();
      const [x, y] = medio(e.touches);
      gesto = { z0: zoom, d0: Math.max(1, dist(e.touches)), ancla: anclaEn(x, y) };
    },
    { passive: true },
  );
  cont.addEventListener(
    'touchmove',
    (e) => {
      if (!gesto || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      const [x, y] = medio(e.touches);
      ultimo = { z: (gesto.z0 * dist(e.touches)) / gesto.d0, x, y };
      if (!cuadro) {
        cuadro = requestAnimationFrame(() => {
          cuadro = 0;
          if (gesto && ultimo) ponerZoom(ultimo.z, gesto.ancla, ultimo.x, ultimo.y);
        });
      }
    },
    { passive: false },
  );
  const soltar = (e: TouchEvent) => {
    if (!gesto || e.touches.length >= 2) return;
    gesto = null;
    ultimo = null;
    programarNitidez();
  };
  cont.addEventListener('touchend', soltar);
  cont.addEventListener('touchcancel', soltar);

  // Ctrl + rueda (y el gesto de pellizco del touchpad, que llega igual)
  cont.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey || !paginas.length) return;
      e.preventDefault();
      cortarAnimacion();
      const delta = Math.max(-60, Math.min(60, e.deltaY));
      ponerZoom(zoom * Math.exp(-delta * 0.004), anclaEn(e.clientX, e.clientY), e.clientX, e.clientY);
    },
    { passive: false },
  );

  // Un toque esconde o muestra las barras; dos toques acercan o alejan.
  let previo = { t: 0, x: 0, y: 0 };
  let esperaToque = 0;
  cont.addEventListener('click', (e) => {
    if (!paginas.length) return;
    const ahora = performance.now();
    if (ahora - previo.t < 320 && Math.hypot(e.clientX - previo.x, e.clientY - previo.y) < 40) {
      clearTimeout(esperaToque);
      previo.t = 0;
      animarZoom(zoom > 1.2 ? 1 : ZOOM_DOBLE_TOQUE, e.clientX, e.clientY);
      return;
    }
    previo = { t: ahora, x: e.clientX, y: e.clientY };
    clearTimeout(esperaToque);
    esperaToque = window.setTimeout(() => {
      if ($('#ver-busca').hidden) ponerLectura(!lectura);
      else (document.activeElement as HTMLElement | null)?.blur?.();
    }, 320);
  });
}

// ---------------------------------------------------------------------------
// Página actual, pastilla y saltos
// ---------------------------------------------------------------------------

function pintarChip(): void {
  $('#ver-pag-txt').textContent = `${actual + 1} / ${paginas.length || 1}`;
  $('#ver-ajustar').hidden = zoom < 1.01;
  $('#ver-zoom-txt').textContent = `${Math.round(zoom * 100)} %`;
}

let esperaGuardar = 0;
function actualizarActual(): void {
  if (!paginas.length) return;
  let i: number;
  if (cont.scrollTop + cont.clientHeight >= cont.scrollHeight - 4) i = paginas.length - 1;
  else {
    const r = cont.getBoundingClientRect();
    const arriba = lectura ? 0 : cab.offsetHeight;
    i = paginaEn(r.top + arriba + (r.height - arriba) * 0.35);
  }
  marcarActual(i);
}

function marcarActual(i: number): void {
  if (i === actual) return;
  actual = i;
  pintarChip();
  clearTimeout(esperaGuardar);
  esperaGuardar = window.setTimeout(guardarPaginaLeida, 800);
}

function irAPagina(i: number): void {
  if (!paginas.length) return;
  i = Math.max(0, Math.min(paginas.length - 1, i));
  const arriba = lectura ? 0 : cab.offsetHeight;
  cont.scrollTo({ top: hoja.offsetTop + paginas[i].el.offsetTop - arriba - 8, left: cont.scrollLeft });
  marcarActual(i);
}

function ponerLectura(v: boolean): void {
  lectura = v;
  pant.classList.toggle('lectura', v);
}

// ---------------------------------------------------------------------------
// Recordar dónde ibas (solo un número por archivo reciente, en este celular)
// ---------------------------------------------------------------------------

function leidas(): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(CLAVE_LEIDAS) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function guardarPaginaLeida(): void {
  const d = estado.doc;
  if (!d?.recienteId || d.id !== docVisto) return;
  const m = leidas();
  delete m[d.recienteId];
  if (actual > 0) m[d.recienteId] = actual;
  const claves = Object.keys(m);
  while (claves.length > 60) delete m[claves.shift()!];
  try {
    localStorage.setItem(CLAVE_LEIDAS, JSON.stringify(m));
  } catch {
    /* sin espacio o en modo privado: no pasa nada */
  }
}

/** Para «Borrar todo lo guardado». */
export function olvidarPaginasLeidas(): void {
  localStorage.removeItem(CLAVE_LEIDAS);
}

// ---------------------------------------------------------------------------
// Buscar
// ---------------------------------------------------------------------------

let resultados: { pagina: number; rects: Rect[] }[] = [];
let resActual = -1;

function pintarResaltados(): void {
  paginas.forEach((p) => p.capa.replaceChildren());
  resultados.forEach((r, k) => {
    const p = paginas[r.pagina];
    if (!p) return;
    for (const rect of r.rects) {
      const el = colocar(crear('span', { class: 'resaltado' }), [rect[0] - 1, rect[1] - 1, rect[2] + 1, rect[3] + 1], p);
      if (k === resActual) el.classList.add('actual');
      p.capa.append(el);
    }
  });
}

function irAResultado(k: number): void {
  if (!resultados.length) return;
  resActual = (k + resultados.length) % resultados.length;
  $('#ver-cuenta').textContent = `${resActual + 1} de ${resultados.length}`;
  pintarResaltados();
  const el = paginas[resultados[resActual].pagina]?.capa.querySelector('.actual');
  el?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
}

function limpiarBusqueda(): void {
  $<HTMLInputElement>('#ver-q').value = '';
  resultados = [];
  resActual = -1;
  $('#ver-cuenta').textContent = '';
  $<HTMLButtonElement>('#ver-ant').disabled = true;
  $<HTMLButtonElement>('#ver-sig').disabled = true;
  pintarResaltados();
}

async function buscar(): Promise<void> {
  const d = estado.doc;
  const q = $<HTMLInputElement>('#ver-q').value.trim();
  if (!d) return;
  if (q.length < 2) {
    resultados = [];
    $('#ver-cuenta').textContent = '';
  } else {
    resultados = await motor.buscarPalabra(d.id, q);
    $('#ver-cuenta').textContent = resultados.length ? `${resultados.length}` : 'Sin resultados';
  }
  resActual = -1;
  $<HTMLButtonElement>('#ver-ant').disabled = resultados.length < 1;
  $<HTMLButtonElement>('#ver-sig').disabled = resultados.length < 1;
  pintarResaltados();
  if (resultados.length) irAResultado(0);
}

function mostrarBusqueda(v: boolean): void {
  $('#ver-busca').hidden = !v;
  $('#ver-buscar').setAttribute('aria-expanded', String(v));
  if (v) {
    ponerLectura(false);
    $('#ver-q').focus();
  } else limpiarBusqueda();
}

// ---------------------------------------------------------------------------
// Hojas: páginas e índice, y opciones
// ---------------------------------------------------------------------------

let minisDe = -1;
let obsMinis: IntersectionObserver | null = null;
let entradas: EntradaIndice[] = [];
let navegar: ReturnType<typeof segmentado>;

function cerrarHojas(): void {
  $('#hoja-paginas').hidden = true;
  $('#hoja-ver-mas').hidden = true;
}

function construirMinis(d: DocAbierto): void {
  minisDe = d.id;
  obsMinis?.disconnect();
  const caja = $('#ver-minis');
  caja.replaceChildren();
  const marcos = d.info.tamanos.map((t) => marcoPagina(t));
  obsMinis = new IntersectionObserver(
    (es) => {
      for (const e of es) {
        if (!e.isIntersecting) continue;
        obsMinis?.unobserve(e.target);
        const i = Number((e.target as HTMLElement).dataset.i);
        if (estado.doc?.id === d.id) pintar(d.id, i, marcos[i]).catch(() => {});
      }
    },
    { root: $('#hoja-paginas .panel'), rootMargin: '300px 0px' },
  );
  marcos.forEach((m, i) => {
    m.el.dataset.i = String(i);
    const b = crear('button', { class: 'mini-pag', type: 'button' }, m.el, crear('span', { textContent: String(i + 1) }));
    b.setAttribute('aria-label', `Página ${i + 1}`);
    b.addEventListener('click', () => {
      cerrarHojas();
      irAPagina(i);
    });
    caja.append(b);
    obsMinis!.observe(m.el);
  });
}

function pintarIndice(): void {
  const caja = $('#ver-indice');
  caja.replaceChildren(
    ...entradas.map((e) => {
      const b = crear('button', { class: 'fila-ind', type: 'button' }, crear('span', { textContent: e.titulo }), crear('small', { textContent: String(e.pagina + 1) }));
      b.style.setProperty('--nivel', String(e.nivel));
      b.addEventListener('click', () => {
        cerrarHojas();
        irAPagina(e.pagina);
      });
      return b;
    }),
  );
  $('#seg-nav').hidden = entradas.length === 0;
}

function marcarActualEnHoja(): void {
  const minis = $$('.mini-pag', $('#ver-minis'));
  minis.forEach((b, i) => b.setAttribute('aria-current', String(i === actual)));
  // en el índice, la última entrada que empieza en o antes de la página actual
  let k = -1;
  entradas.forEach((e, j) => {
    if (e.pagina <= actual) k = j;
  });
  $$('.fila-ind', $('#ver-indice')).forEach((b, j) => b.setAttribute('aria-current', String(j === k)));
  const vista = navegar.valor() === 'indice' ? $$('.fila-ind', $('#ver-indice'))[k] : minis[actual];
  vista?.scrollIntoView({ block: 'center' });
}

function abrirPaginas(): void {
  const d = estado.doc;
  if (!d || !paginas.length) return;
  $('#hoja-paginas').hidden = false;
  $('#ir-de').textContent = `de ${paginas.length}`;
  const num = $<HTMLInputElement>('#ir-num');
  num.max = String(paginas.length);
  num.value = '';
  num.placeholder = String(actual + 1);
  if (minisDe !== d.id) construirMinis(d);
  marcarActualEnHoja();
}

function ponerNoche(v: boolean): void {
  pant.classList.toggle('ver-noche', v);
  $('#sw-noche').setAttribute('aria-checked', String(v));
  try {
    if (v) localStorage.setItem(CLAVE_NOCHE, '1');
    else localStorage.removeItem(CLAVE_NOCHE);
  } catch {
    /* sin espacio: queda solo por ahora */
  }
}

// ---------------------------------------------------------------------------
// Abrir un PDF en el visor
// ---------------------------------------------------------------------------

function construir(d: DocAbierto): void {
  docVisto = d.id;
  cortarAnimacion();
  zoom = 1;
  actual = 0;
  hoja.style.width = '100%';
  ponerLectura(false);
  mostrarBusqueda(false);
  resolucion = new Map();
  pidiendo = new Set();
  conEnlaces = new Set();
  cerca.clear();
  obsCerca?.disconnect();
  obsLejos?.disconnect();
  minisDe = -1;
  entradas = [];
  pintarIndice();
  navegar.poner('minis');
  $('#ver-minis').hidden = false;
  $('#ver-indice').hidden = true;

  paginas = d.info.tamanos.map((t) => marcoPagina(t));
  obsCerca = new IntersectionObserver(
    (es) => {
      for (const e of es) {
        const i = Number((e.target as HTMLElement).dataset.i);
        if (e.isIntersecting) {
          cerca.add(i);
          if (!gesto && !animando) void asegurar(i);
        } else cerca.delete(i);
      }
    },
    { root: cont, rootMargin: '700px 0px' },
  );
  obsLejos = new IntersectionObserver(
    (es) => {
      for (const e of es) if (!e.isIntersecting) liberar(Number((e.target as HTMLElement).dataset.i));
    },
    { root: cont, rootMargin: '300% 0px' },
  );
  hoja.replaceChildren();
  paginas.forEach((p, i) => {
    p.el.dataset.i = String(i);
    hoja.append(p.el);
    obsCerca!.observe(p.el);
    obsLejos!.observe(p.el);
  });
  cont.scrollTo(0, 0);
  pintarChip();

  motor
    .indice(d.id)
    .then((lista) => {
      if (d.id !== docVisto) return;
      entradas = lista;
      pintarIndice();
    })
    .catch(() => {});

  const guardada = d.recienteId ? leidas()[d.recienteId] : undefined;
  if (typeof guardada === 'number' && guardada > 0 && guardada < paginas.length) {
    irAPagina(guardada);
    avisar(`Seguiste en la página ${guardada + 1}, donde ibas.`);
  }
}

export function iniciarVer(): void {
  pant = $('.pant[data-p="ver"]');
  cab = $('#ver-cab');
  cont = $('#ver-paginas');
  hoja = $('#ver-hoja');

  // la altura de la cabecera es el margen de arriba de las páginas
  new ResizeObserver(() => cont.style.setProperty('--cab', `${cab.offsetHeight}px`)).observe(cab);

  let cuadro = 0;
  cont.addEventListener(
    'scroll',
    () => {
      if (!cuadro) {
        cuadro = requestAnimationFrame(() => {
          cuadro = 0;
          actualizarActual();
        });
      }
    },
    { passive: true },
  );
  window.addEventListener('resize', () => estado.pantalla === 'ver' && programarNitidez());
  // al cerrar la app o pasar a otra, se guarda dónde ibas
  document.addEventListener('visibilitychange', () => document.hidden && estado.pantalla === 'ver' && guardarPaginaLeida());
  window.addEventListener('pagehide', () => estado.pantalla === 'ver' && guardarPaginaLeida());
  iniciarGestos();

  // buscar
  const q = $<HTMLInputElement>('#ver-q');
  let espera = 0;
  q.addEventListener('input', () => {
    clearTimeout(espera);
    espera = window.setTimeout(buscar, 350);
  });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (resultados.length) irAResultado(resActual + 1);
      else void buscar();
    } else if (e.key === 'Escape') mostrarBusqueda(false);
  });
  $('#ver-buscar').addEventListener('click', () => mostrarBusqueda($('#ver-busca').hidden !== false));
  $('#ver-cerrar-busca').addEventListener('click', () => mostrarBusqueda(false));
  $('#ver-sig').addEventListener('click', () => irAResultado(resActual + 1));
  $('#ver-ant').addEventListener('click', () => irAResultado(resActual - 1));

  // pastilla
  $('#ver-pag').addEventListener('click', abrirPaginas);
  $('#ver-ajustar').addEventListener('click', () => animarZoom(1, ...centroDeLaVista()));

  // hoja de páginas
  navegar = segmentado($('#seg-nav'), 'nav', (v) => {
    $('#ver-minis').hidden = v !== 'minis';
    $('#ver-indice').hidden = v !== 'indice';
    marcarActualEnHoja();
  });
  $('#form-ir').addEventListener('submit', (e) => {
    e.preventDefault();
    const n = Number($<HTMLInputElement>('#ir-num').value);
    if (!Number.isInteger(n) || n < 1 || n > paginas.length) {
      avisar(`Escribe un número del 1 al ${paginas.length}.`);
      return;
    }
    cerrarHojas();
    irAPagina(n - 1);
  });

  // opciones
  $('#ver-mas').addEventListener('click', () => ($('#hoja-ver-mas').hidden = false));
  interruptor($('#sw-noche'), ponerNoche);
  ponerNoche(localStorage.getItem(CLAVE_NOCHE) === '1');
  $('#ver-compartir').addEventListener('click', () => {
    const d = estado.doc;
    cerrarHojas();
    if (d) void compartir(d.bytes, d.nombre);
  });
  $('#ver-guardar').addEventListener('click', () => {
    const d = estado.doc;
    cerrarHojas();
    if (!d) return;
    descargar(d.bytes, d.nombre);
    avisar('Guardado en Descargas.');
  });
  $('#ver-otras').addEventListener('click', () => {
    cerrarHojas();
    ir('acciones');
  });

  // cerrar las hojas: con la X, tocando fuera o con Escape
  for (const h of [$('#hoja-paginas'), $('#hoja-ver-mas')]) {
    h.addEventListener('click', (e) => {
      if (e.target === h || (e.target as Element).closest('[data-cerrar-hoja]')) h.hidden = true;
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && estado.pantalla === 'ver') cerrarHojas();
  });

  alMostrar('ver', {
    entrar() {
      const d = estado.doc;
      if (!d) return;
      $('#ver-titulo').textContent = d.nombre;
      $('#ver-sub').textContent = paginasTxt(d.info.paginas);
      cont.style.setProperty('--cab', `${cab.offsetHeight}px`);
      if (docVisto === d.id) programarNitidez();
      else construir(d);
      cont.focus({ preventScroll: true });
    },
    salir() {
      cerrarHojas();
      ponerLectura(false);
      guardarPaginaLeida();
    },
  });
}
