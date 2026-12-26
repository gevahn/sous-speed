import { coreIndex } from "../control/core";
// Countdown, oldest log index and firmware extensions may change without a
// new measurement. Preserve mode, placement and battery transitions.
export function sameProbeSample(
  previous: Uint8Array | undefined,
  b: Uint8Array,
) {
  if (!previous || previous.length < 30 || b.length < 30) return false;
  for (let i = 4; i <= 22; i++) if (previous[i] !== b[i]) return false;
  return (previous[23] & 15) === (b[23] & 15);
}
export function temperatures(bytes: Uint8Array) {
  if (bytes.length !== 13) throw Error("Expected 13 bytes");
  let n = 0n;
  for (let i = 12; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
  return Array.from(
    { length: 8 },
    (_, i) => Number((n >> BigInt(13 * i)) & 8191n) / 20 - 20,
  );
}
export function probe(b: Uint8Array, locked?: number) {
  if (b.length < 30) throw Error("Short probe status");
  const view = new DataView(b.buffer, b.byteOffset),
    t = temperatures(b.slice(8, 21));
  const index = (b[22] >> 1) & 7,
    surface = 3 + ((b[22] >> 4) & 3),
    ambient = 4 + (b[22] >> 6),
    meatCount = Math.min(surface, ambient, 6),
    core = coreIndex(t, meatCount, locked);
  let bits = 0n;
  for (let i = 29; i >= 23; i--) bits = bits * 256n + BigInt(b[i]);
  const read = (pos: number, width: number) =>
    Number((bits >> BigInt(pos)) & ((1n << BigInt(width)) - 1n));
  return {
    predictionMode: read(4, 2),
    predictionType: read(6, 2),
    predictionSetpoint: read(8, 10) / 10,
    heatStart: read(18, 10) / 10,
    secondsRemaining: read(28, 17),
    estimatedCore: read(45, 11) / 10 - 20,
    oldest: view.getUint32(0, true),
    newest: view.getUint32(4, true),
    t,
    core,
    reportedCore: index < 6 ? index : 0,
    meatCount,
    surface,
    ambient,
    mode: b[21] & 3,
    color: (b[21] >> 2) & 7,
    id: b[21] >> 5,
    low: !!(b[22] & 1),
    prediction: b[23] & 15,
  };
}
