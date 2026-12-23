import { zlibSync } from "fflate";

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length + 12);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/**
 * PNG propio en vez del que da el navegador: siempre produce los mismos bytes
 * y admite 16 bits y paleta, que `canvas.toBlob` no ofrece.
 */
function encode(width: number, height: number, depth: 8 | 16, color: 0 | 2 | 3, rows: Uint8Array, palette?: Uint8Array): Uint8Array {
  const bytes = rows.length / height;
  const raw = new Uint8Array((bytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const at = y * (bytes + 1);
    // Filtro «Up»: guarda la diferencia con la fila de arriba. Con paleta no ayuda.
    raw[at] = color === 3 ? 0 : 2;
    for (let x = 0; x < bytes; x++) {
      raw[at + 1 + x] = rows[y * bytes + x] - (color === 3 || y === 0 ? 0 : rows[(y - 1) * bytes + x]);
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([depth, color], 8);
  const parts = [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", header), ...(palette ? [chunk("PLTE", palette)] : []),
    chunk("IDAT", zlibSync(raw, { level: 6 })), chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function rgbPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const rows = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    for (let k = 0; k < 3; k++) rows[i * 3 + k] = rgba[i * 4 + k];
  }
  return encode(width, height, 8, 2, rows);
}

/** Imagen con paleta: el valor de cada píxel es un índice y al abrirla se ve en color. */
export function indexedPng(width: number, height: number, indices: Uint8Array, colors: readonly string[]): Uint8Array {
  const palette = Uint8Array.from(colors.flatMap((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))));
  return encode(width, height, 8, 3, indices, palette);
}

export function grey16Png(width: number, height: number, values: Uint16Array): Uint8Array {
  const rows = new Uint8Array(values.length * 2);
  values.forEach((v, i) => rows.set([v >> 8, v & 255], i * 2));
  return encode(width, height, 16, 0, rows);
}
