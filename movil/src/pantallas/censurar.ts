import { alMostrar, estado, mostrarListo, pintarArchivoActual } from '../app';
import { PATRONES, TIPOS, type Tipo } from '../censura/patrones';
import { motor } from '../motor/cliente';
import type { Encontrado, Rect, ZonaCensura } from '../motor/operaciones';
import { colocar, crearVisor, puntoEnPagina, type PaginaDibujada, type Visor } from '../pagina';
import { $, conProgreso, crear, icono, segmentado, sinExtension } from '../util';

const CORTOS: Record<Tipo | 'termino', string> = {
  cedula: 'Cédulas', nit: 'NIT', celular: 'Celulares', telefono: 'Teléfonos', correo: 'Correos', cuenta: 'Cuentas',
  tarjeta: 'Tarjetas', direccion: 'Direcciones', placa: 'Placas', fecha: 'Fechas', termino: 'Palabras',
};

interface Manual {
  id: number;
  pagina: number;
  rect: Rect;
}

let hallazgos: Encontrado[] = [];
const omitidos = new Set<number>();
const activos = new Set<Tipo | 'termino'>();
let manuales: Manual[] = [];
let sigManual = 1;
let visor: Visor | null = null;
let docVisto = -1;
let dibujando = false;

const terminos = () =>
  $<HTMLInputElement>('#cens-terminos').value.split(/[;\n]/).map((t) => t.trim()).filter((t) => t.length >= 2);

function vigentes(): Encontrado[] {
  return hallazgos.filter((h) => activos.has(h.tipo) && !omitidos.has(h.id));
}

function pintarChips(): void {
  const cont = $('#chips-cens');
  cont.replaceChildren();
  const cuenta = new Map<Tipo | 'termino', number>();
  for (const h of hallazgos) cuenta.set(h.tipo, (cuenta.get(h.tipo) ?? 0) + 1);
  const orden: (Tipo | 'termino')[] = [...TIPOS, 'termino'];
  for (const t of orden) {
    const n = cuenta.get(t);
    if (!n) continue;
    const chip = crear('button', { class: 'chip' }, icono('i-check'), `${CORTOS[t]} `, crear('span', { class: 'n', textContent: String(n) }));
    chip.setAttribute('aria-pressed', String(activos.has(t)));
    chip.addEventListener('click', () => {
      if (activos.has(t)) activos.delete(t);
      else activos.add(t);
      chip.setAttribute('aria-pressed', String(activos.has(t)));
      pintarMarcas();
    });
    cont.append(chip);
  }
  if (!cont.children.length) {
    cont.append(crear('p', { class: 'ayuda', textContent: 'No encontré datos personales en el texto de este PDF. Puedes buscar otras palabras o tapar una zona a mano.' }));
  }
}

function pintarMarcas(): void {
  if (!visor) return;
  const p = visor.actual();
  const i = visor.pagina();
  p.capa.replaceChildren();
  for (const h of hallazgos) {
    if (h.pagina !== i || !activos.has(h.tipo)) continue;
    for (const r of h.rects) {
      const m = colocar(crear('button', { class: 'marca-c', ariaLabel: `${CORTOS[h.tipo]}: ${h.texto}` }), ensanchar(r), p);
      m.classList.toggle('omitida', omitidos.has(h.id));
      m.addEventListener('click', () => {
        if ($('#cens-visor').classList.contains('final') || dibujando) return;
        if (omitidos.has(h.id)) omitidos.delete(h.id);
        else omitidos.add(h.id);
        pintarMarcas();
      });
      p.capa.append(m);
    }
  }
  for (const z of manuales) {
    if (z.pagina !== i) continue;
    const quitar = crear('button', { class: 'quitar-z', ariaLabel: 'Quitar esta zona' }, icono('i-cerrar'));
    quitar.addEventListener('click', (e) => {
      e.stopPropagation();
      manuales = manuales.filter((m) => m.id !== z.id);
      pintarMarcas();
    });
    p.capa.append(colocar(crear('div', { class: 'marca-c manual' }, quitar), z.rect, p));
  }
  resumen();
}

/** Un poco de aire alrededor del texto para que la marca se vea bien. */
function ensanchar(r: Rect): Rect {
  return [r[0] - 0.5, r[1] - 0.5, r[2] + 0.5, r[3] + 0.5];
}

function resumen(): void {
  const n = vigentes().length + manuales.length;
  $('#cens-resumen').innerHTML = n ? `<b>${n} ${n === 1 ? 'dato' : 'datos'}</b> para censurar` : 'Nada marcado todavía';
  $<HTMLButtonElement>('#btn-censurar').disabled = n === 0;
}

async function buscar(): Promise<void> {
  const d = estado.doc;
  if (!d) return;
  hallazgos = await motor.buscarDatos(d.id, [...TIPOS], terminos());
  omitidos.clear();
  pintarChips();
  pintarMarcas();
}

function activarDibujo(p: PaginaDibujada): void {
  let inicio: [number, number] | null = null;
  let nueva: HTMLElement | null = null;
  p.el.addEventListener('pointerdown', (e) => {
    if (!dibujando) return;
    e.preventDefault();
    p.el.setPointerCapture(e.pointerId);
    inicio = puntoEnPagina(e, p);
    nueva = crear('div', { class: 'zona-nueva' });
    p.capa.append(nueva);
  });
  p.el.addEventListener('pointermove', (e) => {
    if (!inicio || !nueva) return;
    const [x, y] = puntoEnPagina(e, p);
    colocar(nueva, [Math.min(inicio[0], x), Math.min(inicio[1], y), Math.max(inicio[0], x), Math.max(inicio[1], y)], p);
  });
  const fin = (e: PointerEvent) => {
    if (!inicio || !nueva) return;
    const [x, y] = puntoEnPagina(e, p);
    const r: Rect = [Math.min(inicio[0], x), Math.min(inicio[1], y), Math.max(inicio[0], x), Math.max(inicio[1], y)];
    nueva.remove();
    inicio = null;
    nueva = null;
    const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
    const rr: Rect = [clamp(r[0], p.ancho), clamp(r[1], p.alto), clamp(r[2], p.ancho), clamp(r[3], p.alto)];
    if (rr[2] - rr[0] > 3 && rr[3] - rr[1] > 3) {
      manuales.push({ id: sigManual++, pagina: visor!.pagina(), rect: rr });
      pintarMarcas();
    }
  };
  p.el.addEventListener('pointerup', fin);
  p.el.addEventListener('pointercancel', () => {
    nueva?.remove();
    inicio = null;
    nueva = null;
  });
}

export function iniciarCensurar(): void {
  segmentado($('#seg-vista'), 'vista', (v) => {
    $('#cens-visor').classList.toggle('final', v === 'final');
    $('#cens-ayuda').textContent = v === 'final'
      ? 'Así se verá: el texto debajo de cada barra negra se borra del archivo.'
      : 'Marca llena: se censura. Toca una marca para dejarla sin censurar.';
  });
  const btnZona = $('#cens-zona');
  btnZona.addEventListener('click', () => {
    dibujando = !dibujando;
    btnZona.setAttribute('aria-pressed', String(dibujando));
    $('#cens-visor').classList.toggle('dibujando', dibujando);
    $('#cens-ayuda').textContent = dibujando
      ? 'Arrastra el dedo sobre la página para tapar una zona. Toca otra vez «Tapar una zona» para terminar.'
      : 'Marca llena: se censura. Toca una marca para dejarla sin censurar.';
  });
  const buscarTerminos = () => {
    activos.add('termino');
    conProgreso('Buscando…', buscar);
  };
  $('#cens-buscar').addEventListener('click', buscarTerminos);
  $('#cens-terminos').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      buscarTerminos();
    }
  });

  alMostrar('censurar', {
    async entrar() {
      pintarArchivoActual($('[data-p="censurar"]'));
      const d = estado.doc;
      if (!d) return;
      if (docVisto !== d.id) {
        docVisto = d.id;
        manuales = [];
        activos.clear();
        for (const t of TIPOS) if (PATRONES[t].activo) activos.add(t);
        activos.add('termino');
        $<HTMLInputElement>('#cens-terminos').value = '';
        hallazgos = [];
        visor = crearVisor($('#cens-visor'), d.id, d.info.tamanos, async (i, p) => {
          activarDibujo(p);
          pintarMarcas();
          const tapada = await motor.coberturaDeImagen(d.id, i).catch(() => 0);
          if (visor?.pagina() === i) $('#cens-escaneado').hidden = tapada < 0.5 || hallazgos.some((h) => h.pagina === i);
        });
        await conProgreso('Buscando datos personales…', buscar);
      }
    },
  });

  $('#btn-censurar').addEventListener('click', async () => {
    const d = estado.doc;
    if (!d) return;
    const marcados = vigentes();
    const zonas: ZonaCensura[] = [
      ...marcados.flatMap((h) => h.rects.map((rect) => ({ pagina: h.pagina, rect }))),
      ...manuales.map((m) => ({ pagina: m.pagina, rect: m.rect })),
    ];
    const r = await conProgreso('Censurando…', () => motor.censurar(d.id, zonas, marcados.map((h) => h.texto)), 'El texto se borra de verdad, no solo se tapa.');
    if (!r) return;
    const n = marcados.length + manuales.length;
    await mostrarListo({
      titulo: 'Datos censurados',
      texto: 'El texto debajo de las barras negras ya no existe en el archivo: no se puede copiar ni buscar.',
      nombre: `${sinExtension(d.nombre)} (censurado).pdf`,
      bytes: r.bytes,
      clave: d.clave,
      datos: [`${n} ${n === 1 ? 'zona' : 'zonas'}`, `${d.info.paginas} ${d.info.paginas === 1 ? 'página' : 'páginas'}`],
      nota: r.quedan.length ? `Revisa el resultado: todavía aparece «${r.quedan[0]}» en otra parte del texto.` : undefined,
    });
  });
}
