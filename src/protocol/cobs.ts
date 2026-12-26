export function encode(bytes: Uint8Array) {
  const out = [0];
  let start = 0;
  for (const b of bytes) {
    if (b) out.push(b);
    if (!b || out.length - start === 255) {
      out[start] = out.length - start;
      start = out.length;
      out.push(0);
    }
  }
  out[start] = out.length - start;
  return Uint8Array.from(out);
}
export function decode(bytes: Uint8Array) {
  if (!bytes.length || bytes.includes(0)) throw Error("Invalid COBS");
  const out = [];
  for (let i = 0; i < bytes.length;) {
    const n = bytes[i++],
      end = i + n - 1;
    if (end > bytes.length) throw Error("Short COBS block");
    while (i < end) out.push(bytes[i++]);
    if (n !== 255 && i < bytes.length) out.push(0);
  }
  return Uint8Array.from(out);
}
export class Frames {
  data: number[] = [];
  push(chunk: Uint8Array, short = false) {
    const frames: Uint8Array[] = [];
    for (const b of chunk) {
      if (b) this.data.push(b);
      else if (this.data.length)
        frames.push(decode(Uint8Array.from(this.data.splice(0))));
      if (this.data.length > 4096) {
        this.data = [];
        throw Error("Frame overflow");
      }
    }
    if (short && chunk.length < 20 && this.data.length) {
      try {
        frames.push(decode(Uint8Array.from(this.data)));
        this.data = [];
      } catch {
        /* incomplete block */
      }
    }
    return frames;
  }
}
