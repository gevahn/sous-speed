import { it, expect } from "vitest";
import { command, Responses } from "./probeUart";
it("encodes inclusive log bounds and handles corrupt, split and coalesced replies", () => {
  expect([...command(4, [12, 0, 0, 0, 14, 0, 0, 0])]).toEqual([
    202, 254, 0x1e, 0xd6, 4, 8, 12, 0, 0, 0, 14, 0, 0, 0,
  ]);
  const frame = Uint8Array.of(
    202,
    254,
    0xb9,
    0xe3,
    4,
    1,
    24,
    12,
    ...Array(23).fill(0),
  );
  const bytes = Uint8Array.of(...frame, ...frame, ...frame);
  bytes[10] = 1;
  const parser = new Responses(),
    seen: number[][] = [];
  const accept = (code: number, ok: boolean, b: Uint8Array) =>
    seen.push([code, Number(ok), b.length, b[0]]);
  parser.push(new DataView(bytes.buffer, 0, 35), accept);
  expect(seen).toEqual([]);
  parser.push(new DataView(bytes.buffer, 35), accept);
  expect(seen).toEqual([
    [4, 1, 24, 12],
    [4, 1, 24, 12],
  ]);
});
