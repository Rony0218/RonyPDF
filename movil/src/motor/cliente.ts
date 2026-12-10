// Lado de la pantalla: llama al worker como si fueran funciones normales que devuelven promesas.
import type { Metodos, Pedido, Respuesta } from './worker';

export class ErrorMotor extends Error {
  constructor(
    mensaje: string,
    readonly codigo: string,
    readonly deUsuario: boolean,
  ) {
    super(mensaje);
    this.name = 'ErrorMotor';
  }
}

type Api = {
  [K in keyof Metodos]: (...args: Parameters<Metodos[K]>) => Promise<ReturnType<Metodos[K]>>;
};

let worker: Worker | null = null;
let n = 0;
const pendientes = new Map<number, { ok: (v: unknown) => void; mal: (e: Error) => void }>();

function iniciar(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<Respuesta>) => {
    const r = e.data;
    const p = pendientes.get(r.n);
    if (!p) return;
    pendientes.delete(r.n);
    if (r.ok) p.ok(r.valor);
    else p.mal(new ErrorMotor(r.mensaje, r.codigo, r.deUsuario));
  };
  worker.onerror = (e) => {
    const err = new ErrorMotor('El motor de PDF se detuvo. Vuelve a intentarlo.', 'caido', true);
    for (const p of pendientes.values()) p.mal(err);
    pendientes.clear();
    worker?.terminate();
    worker = null;
    console.error(e);
  };
  return worker;
}

function llamar(metodo: keyof Metodos, args: unknown[]): Promise<unknown> {
  const w = iniciar();
  return new Promise((ok, mal) => {
    const id = ++n;
    pendientes.set(id, { ok, mal });
    const pedido: Pedido = { n: id, metodo, args };
    w.postMessage(pedido);
  });
}

export const motor = new Proxy({} as Api, {
  get: (_t, metodo: string) => (...args: unknown[]) => llamar(metodo as keyof Metodos, args),
});

/** Carga el motor por adelantado (el wasm pesa) sin bloquear nada. */
export function precalentar(): void {
  iniciar();
}
