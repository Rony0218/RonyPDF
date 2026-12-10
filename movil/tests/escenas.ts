/**
 * Banco de fotos difíciles para el escáner: lo que pasa con un celular de verdad (mesas claras,
 * madera, sombras de la mano, poca luz, reflejos, hojas que se salen del cuadro, desenfoque…).
 * Cada escena sabe dónde están las esquinas de verdad; se mide el error de la detección.
 */
import type { Imagen, Punto } from '../src/escaner/procesar';
import {
  cuadrilatero, cuadros, desenfoque, formulario, hoja, imagenLisa, luz, madera, mesa, pintarPagina,
  reflejo, ruido, sombraDeHoja, sombraElipse, superficie, type RGB,
} from './sinteticas';

export interface Escena {
  nombre: string;
  /** Caso que el detector todavía no resuelve: se mide, pero no hace fallar las pruebas. */
  dificil?: boolean;
  armar: () => { img: Imagen; verdad: Punto[] };
}

const V = { w: 960, h: 1280 }; // foto de pie
const H = { w: 1280, h: 960 }; // foto acostada

/** Cédula con puntas redondeadas, foto y renglones de datos. */
function cedula(fondo: RGB = [205, 218, 236]): (u: number, v: number, c: RGB) => boolean | void {
  return (u, v, c) => {
    const cw = 856;
    const ch = 540;
    const rr = 0.037 * cw;
    const px = u * cw;
    const py = v * ch;
    const dx = px < rr ? rr - px : px > cw - rr ? px - (cw - rr) : 0;
    const dy = py < rr ? rr - py : py > ch - rr ? py - (ch - rr) : 0;
    if (dx * dx + dy * dy > rr * rr) return;
    let color: RGB = fondo;
    if (u > 0.06 && u < 0.32 && v > 0.2 && v < 0.85) color = [120, 100, 90];
    if (u > 0.4 && u < 0.92 && v > 0.25 && v < 0.85 && ((v - 0.25) / 0.12) % 1 < 0.3) color = [40, 45, 70];
    c[0] = color[0];
    c[1] = color[1];
    c[2] = color[2];
  };
}

/** Pinta la escena: fondo, sombra de la hoja, hoja y luego la cámara (luz, reflejo, foco, ruido). */
function foto(
  t: { w: number; h: number },
  fondo: (img: Imagen) => void,
  verdad: Punto[],
  pagina: (u: number, v: number, c: RGB) => void,
  camara: { sombra?: [number, number, number]; luz?: (x: number, y: number) => number; reflejo?: [number, number, number, number]; foco?: number; ruido?: number; antes?: (img: Imagen) => void; despues?: (img: Imagen) => void } = {},
): { img: Imagen; verdad: Punto[] } {
  const img = imagenLisa(t.w, t.h, [0, 0, 0]);
  fondo(img);
  camara.antes?.(img);
  if (camara.sombra) sombraDeHoja(img, verdad, camara.sombra[0], camara.sombra[1], camara.sombra[2]);
  pintarPagina(img, verdad, pagina);
  camara.despues?.(img);
  if (camara.luz) luz(img, camara.luz);
  if (camara.reflejo) reflejo(img, ...camara.reflejo);
  desenfoque(img, camara.foco ?? 1);
  ruido(img, camara.ruido ?? 5, 99);
  return { img, verdad };
}

/** Punto donde la recta a→b cruza la horizontal y = Y. */
function cruzaY(a: Punto, b: Punto, Y: number): Punto {
  const t = (Y - a.y) / (b.y - a.y);
  return { x: a.x + t * (b.x - a.x), y: Y };
}

const viñeta = (w: number, h: number, k = 0.35) => (x: number, y: number) => 1 - k * (((x - w / 2) / w) ** 2 + ((y - h / 2) / h) ** 2) * 2;

export const ESCENAS: Escena[] = [
  {
    nombre: 'hoja blanca sobre escritorio blanco',
    armar: () => foto(V, (i) => superficie(i, [226, 226, 222], 1), cuadrilatero(470, 650, 700, 960, 6, 0.08), hoja({ papel: [244, 243, 239] }), {
      sombra: [5, 8, 0.12],
      luz: viñeta(V.w, V.h, 0.25),
    }),
  },
  {
    nombre: 'hoja sobre madera clara',
    armar: () => foto(V, (i) => madera(i, [196, 158, 116], 2), cuadrilatero(480, 640, 720, 990, -9, 0.1), hoja(), { sombra: [4, 6, 0.2], luz: viñeta(V.w, V.h) }),
  },
  {
    nombre: 'hoja sobre madera oscura con sombra del celular',
    armar: () => foto(V, (i) => madera(i, [92, 62, 40], 3), cuadrilatero(480, 660, 740, 1020, 4, 0.12), hoja(), {
      luz: sombraElipse(250, 1050, 380, 260, 0.55),
    }),
  },
  {
    nombre: 'hoja que se sale por abajo del cuadro',
    armar: () => {
      const q = cuadrilatero(480, 760, 800, 1100, 3, 0.1);
      const r = foto(V, (i) => mesa(i, [80, 70, 64], 4), q, hoja(), { luz: viñeta(V.w, V.h) });
      return { img: r.img, verdad: [q[0], q[1], cruzaY(q[1], q[2], V.h), cruzaY(q[0], q[3], V.h)] };
    },
  },
  {
    nombre: 'hoja que llena casi todo el cuadro',
    armar: () => foto(V, (i) => mesa(i, [110, 100, 92], 5), cuadrilatero(480, 640, 880, 1200, 1.5, 0.04), hoja(), { luz: viñeta(V.w, V.h) }),
  },
  {
    nombre: 'poca luz, con ruido y algo desenfocada',
    armar: () => foto(V, (i) => mesa(i, [70, 60, 55], 6), cuadrilatero(480, 640, 700, 980, -12, 0.1), hoja(), {
      luz: (x, y) => 0.45 * viñeta(V.w, V.h, 0.5)(x, y),
      foco: 2,
      ruido: 22,
    }),
  },
  {
    nombre: 'reflejo de lámpara sobre mesa gris',
    armar: () => foto(V, (i) => superficie(i, [128, 128, 130], 7), cuadrilatero(470, 650, 720, 1000, 7, 0.1), hoja(), {
      reflejo: [620, 380, 260, 70],
    }),
  },
  {
    // Los cuadros blancos tienen el mismo tono del papel: medio borde no se ve. Pendiente.
    nombre: 'mantel a cuadros rojo y blanco',
    dificil: true,
    armar: () => foto(V, (i) => cuadros(i, [190, 40, 45], [236, 232, 226], 70), cuadrilatero(480, 640, 700, 960, -6, 0.08), hoja(), { sombra: [4, 6, 0.2] }),
  },
  {
    nombre: 'cédula sobre mesa clara',
    armar: () => foto(H, (i) => superficie(i, [208, 206, 200], 8), cuadrilatero(640, 480, 780, 492, -5, 0.05), cedula(), { sombra: [3, 4, 0.15], luz: viñeta(H.w, H.h) }),
  },
  {
    nombre: 'cédula sobre madera oscura',
    armar: () => foto(H, (i) => madera(i, [80, 55, 38], 9), cuadrilatero(630, 470, 820, 517, 9, 0.06), cedula(), { luz: viñeta(H.w, H.h) }),
  },
  {
    nombre: 'recibo largo sobre madera clara',
    armar: () => foto(V, (i) => madera(i, [200, 165, 125], 10), cuadrilatero(480, 640, 330, 1150, 5, 0.05), hoja({ papel: [247, 247, 242], interlineado: 0.012 }), { sombra: [3, 5, 0.2] }),
  },
  {
    nombre: 'hoja amarilla sobre mesa gris',
    armar: () => foto(V, (i) => superficie(i, [150, 150, 152], 11), cuadrilatero(480, 640, 720, 980, 10, 0.1), hoja({ papel: [240, 222, 140] })),
  },
  {
    nombre: 'formulario con encabezado oscuro al borde',
    armar: () => foto(V, (i) => mesa(i, [60, 50, 45], 12), cuadrilatero(480, 640, 740, 1000, -5, 0.1), formulario(undefined, undefined, true)),
  },
  {
    nombre: 'hoja encima de otra hoja',
    armar: () => {
      const abajo = cuadrilatero(430, 600, 740, 1000, -14, 0.08);
      const arriba = cuadrilatero(510, 690, 720, 980, 4, 0.1);
      return foto(V, (i) => madera(i, [90, 64, 44], 13), arriba, formulario(), {
        antes: (i) => {
          pintarPagina(i, abajo, hoja({ papel: [236, 234, 228] }));
          sombraDeHoja(i, arriba, 5, 7, 0.18);
        },
      });
    },
  },
  {
    nombre: 'sábana gris claro con textura',
    armar: () => foto(V, (i) => superficie(i, [180, 182, 186], 14, 40), cuadrilatero(480, 640, 700, 960, 8, 0.12), hoja(), { foco: 2, sombra: [4, 6, 0.15] }),
  },
  {
    nombre: 'foto movida (desenfoque fuerte)',
    armar: () => foto(V, (i) => mesa(i, [75, 60, 50], 15), cuadrilatero(480, 640, 720, 990, -7, 0.1), hoja(), { foco: 5 }),
  },
  {
    nombre: 'perspectiva muy fuerte sobre escritorio gris',
    armar: () => foto(V, (i) => superficie(i, [160, 158, 154], 16), cuadrilatero(480, 700, 820, 900, 0, 0.35), hoja(), { luz: viñeta(V.w, V.h) }),
  },
  {
    nombre: 'hoja blanca sobre mesa blanca con luz de lado',
    armar: () => foto(H, (i) => superficie(i, [232, 231, 228], 17), cuadrilatero(640, 480, 900, 660, -4, 0.06), hoja({ papel: [246, 246, 244] }), {
      sombra: [-4, 5, 0.1],
      luz: (x) => 1.05 - 0.3 * (x / H.w),
    }),
  },
  {
    nombre: 'recibo sostenido con los dedos encima del borde',
    armar: () =>
      foto(V, (i) => madera(i, [120, 88, 60], 18), cuadrilatero(480, 640, 420, 1100, -4, 0.05), hoja({ papel: [247, 246, 240], interlineado: 0.014 }), {
        sombra: [3, 5, 0.2],
        luz: viñeta(V.w, V.h),
        despues: (i) => {
          // dos dedos sobre el borde izquierdo, a media altura
          for (const [cx, cy] of [[275, 560], [282, 690]]) {
            pintarPagina(i, cuadrilatero(cx, cy, 150, 70, -4, 0), (_u, _v, c) => {
              c[0] = 214;
              c[1] = 160;
              c[2] = 130;
            });
          }
        },
      }),
  },
  {
    nombre: 'hoja de cuaderno con renglones hasta el borde',
    armar: () =>
      foto(V, (i) => superficie(i, [96, 92, 90], 19), cuadrilatero(480, 640, 720, 960, 7, 0.08), (u, v, c) => {
        let color: RGB = [246, 246, 240];
        if (v > 0.1 && ((v - 0.1) / 0.03) % 1 < 0.06) color = [140, 170, 215]; // renglón azul de lado a lado
        if (Math.abs(u - 0.12) < 0.003) color = [220, 120, 120]; // margen rojo
        if (u > 0.15 && u < 0.8 && v > 0.13 && v < 0.5 && ((v - 0.1) / 0.03) % 1 > 0.5 && ((v - 0.1) / 0.03) % 1 < 0.8 && (u * 37) % 1 < 0.6) color = [40, 50, 110];
        c[0] = color[0];
        c[1] = color[1];
        c[2] = color[2];
      }, { luz: viñeta(V.w, V.h) }),
  },
  {
    nombre: 'papel quemado por la luz sobre mesa clara',
    armar: () =>
      foto(V, (i) => superficie(i, [218, 216, 212], 20), cuadrilatero(480, 650, 700, 960, -5, 0.08), hoja({ papel: [255, 255, 255] }), {
        sombra: [3, 6, 0.1],
        reflejo: [480, 600, 500, 25],
      }),
  },
  {
    nombre: 'cédula lejos (poco más del 15 % del cuadro)',
    armar: () => foto(H, (i) => madera(i, [100, 72, 50], 21), cuadrilatero(660, 470, 560, 353, 7, 0.04), cedula(), { luz: viñeta(H.w, H.h) }),
  },
  {
    nombre: 'celular negro pegado a la hoja',
    armar: () =>
      foto(V, (i) => superficie(i, [150, 140, 128], 22), cuadrilatero(450, 640, 680, 940, 3, 0.08), hoja(), {
        antes: (i) => pintarPagina(i, cuadrilatero(840, 700, 200, 400, 3, 0), (_u, _v, c) => {
          c[0] = c[1] = c[2] = 18;
        }),
      }),
  },
];

