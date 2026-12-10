// Fotos de la galería: se enderezan según su orientación EXIF y se reducen a un tamaño razonable.
import { crear } from './util';

export const LADO_MAX = 2400;

export interface Foto {
  jpeg: Uint8Array;
  ancho: number;
  alto: number;
  url: string;
}

export async function lienzoAJpeg(c: HTMLCanvasElement | OffscreenCanvas, calidad = 0.86): Promise<Uint8Array> {
  const blob = 'convertToBlob' in c
    ? await c.convertToBlob({ type: 'image/jpeg', quality: calidad })
    : await new Promise<Blob>((ok, mal) => c.toBlob((b) => (b ? ok(b) : mal(new Error('toBlob'))), 'image/jpeg', calidad));
  return new Uint8Array(await blob.arrayBuffer());
}

export async function prepararFoto(f: Blob, ladoMax = LADO_MAX): Promise<Foto> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
  } catch {
    throw Object.assign(new Error('No pude leer esa imagen. Prueba con una foto JPG o PNG.'), { deUsuario: true });
  }
  const e = Math.min(1, ladoMax / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * e));
  const h = Math.max(1, Math.round(bmp.height * e));
  const c = crear('canvas', { width: w, height: h });
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const jpeg = await lienzoAJpeg(c);
  return { jpeg, ancho: w, alto: h, url: URL.createObjectURL(new Blob([jpeg as BlobPart], { type: 'image/jpeg' })) };
}
