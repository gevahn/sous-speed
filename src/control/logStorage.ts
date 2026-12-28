import type { ProbeHistory } from "./probeHistory";

// Recovered rows are append-only. Cache completed blocks so a ten-second
// checkpoint doesn't re-encode the entire cook. Keep legacy JSON readable.
type Rows = ProbeHistory["samples"];
const blocks = new WeakMap<Rows, string[]>();
const size = 300,
  stride = 56;
function encode(rows: Rows, start: number) {
  const n = Math.min(size, rows.length - start);
  const view = new DataView(new ArrayBuffer(n * stride));
  for (let i = 0; i < n; i++) {
    const row = rows[start + i],
      p = i * stride;
    view.setUint32(p, row.seq);
    view.setFloat64(p + 4, row.at);
    for (let j = 0; j < 8; j++)
      view.setUint16(p + 12 + 2 * j, Math.round((row.t[j] + 20) * 20));
    view.setFloat64(p + 28, row.bath ?? NaN);
    view.setFloat64(p + 36, row.model ?? NaN);
    view.setUint32(p + 44, row.credited ?? 0xffffffff);
    view.setUint32(p + 48, row.replaced ?? 0xffffffff);
    view.setUint32(p + 52, row.probeOnly ?? 0xffffffff);
  }
  return btoa(String.fromCharCode(...new Uint8Array(view.buffer)));
}
export function storeRows(rows: Rows) {
  if (rows.length < size) return rows;
  const done = blocks.get(rows) ?? [];
  blocks.set(rows, done);
  while ((done.length + 1) * size <= rows.length)
    done.push(encode(rows, done.length * size));
  return {
    blocksV1:
      rows.length % size ? [...done, encode(rows, done.length * size)] : done,
  };
}
export function loadRows(parts: string[]) {
  const rows: Rows = [];
  for (const part of parts) {
    const bytes = Uint8Array.from(atob(part), (s) => s.charCodeAt(0));
    if (bytes.length % stride || bytes.length > size * stride)
      throw Error("Invalid stored log block");
    const v = new DataView(bytes.buffer);
    const duration = (p: number) =>
      v.getUint32(p) === 0xffffffff ? undefined : v.getUint32(p);
    const temp = (p: number) =>
      Number.isNaN(v.getFloat64(p)) ? undefined : v.getFloat64(p);
    for (let p = 0; p < bytes.length; p += stride) {
      rows.push({
        seq: v.getUint32(p),
        at: v.getFloat64(p + 4),
        t: Array.from(
          { length: 8 },
          (_, j) => v.getUint16(p + 12 + 2 * j) / 20 - 20,
        ),
        bath: temp(p + 28),
        model: temp(p + 36),
        credited: duration(p + 44),
        replaced: duration(p + 48),
        probeOnly: duration(p + 52),
      });
    }
  }
  return rows;
}
