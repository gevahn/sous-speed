import { encode } from "./cobs";
import { celsius } from "../temperature";
export { celsius, fahrenheit } from "../temperature";
export enum Cmd {
  Set = 3,
  Target = 4,
  Sensors = 5,
  Units = 7,
  Start = 10,
  Stop = 11,
  Timer = 16,
  Minutes = 18,
  Firmware = 26,
}
export function integer(n: number) {
  if (!Number.isInteger(n) || n < 0 || n > 2147483647)
    throw Error("Invalid value");
  const bytes = [8];
  while (n >= 128) {
    bytes.push((n & 127) | 128);
    n >>>= 7;
  }
  return [...bytes, n];
}
export function frame(type: number, payload: number[] = []) {
  return Uint8Array.of(...encode(Uint8Array.of(0, type, ...payload)), 0);
}
function fields(bytes: Uint8Array) {
  let i = 0;
  function read() {
    let v = 0n;
    for (let shift = 0n; shift <= 63n; shift += 7n) {
      if (i >= bytes.length) break;
      const b = bytes[i++];
      v |= BigInt(b & 127) << shift;
      if (b < 128) {
        // Accept uint32 and sign-extended int32 only. Truncating larger
        // values could turn a malformed unit or setpoint into a valid one.
        if (
          v > 0xffffffffn &&
          (v < 0xffffffff80000000n || v > 0xffffffffffffffffn)
        )
          throw Error("Varint outside 32-bit range");
        return Number(BigInt.asIntN(32, v));
      }
    }
    throw Error("Invalid varint");
  }
  const nums = new Map<number, number>(),
    blocks = new Map<number, Uint8Array[]>();
  while (i < bytes.length) {
    const key = read(),
      tag = key >>> 3;
    if (!tag) throw Error("Invalid tag");
    if ((key & 7) === 0) nums.set(tag, read());
    else if ((key & 7) === 2) {
      const n = read();
      if (n < 0 || i + n > bytes.length) throw Error("Invalid length");
      blocks.set(tag, [...(blocks.get(tag) ?? []), bytes.slice(i, i + n)]);
      i += n;
    } else throw Error("Unsupported wire type");
  }
  return {
    num(tag: number) {
      const n = nums.get(tag);
      if (n === undefined) throw Error("Missing field");
      return n;
    },
    list: (tag: number) => blocks.get(tag) ?? [],
  };
}
export const value = (bytes: Uint8Array) => fields(bytes).num(1);
export function sensor(bytes: Uint8Array) {
  const f = fields(bytes),
    raw = f.num(1),
    unit = f.num(2),
    type = f.num(3);
  const scaled = raw / [10, 10, 1, 1, 100, 100, 1, 1][unit];
  if (
    !Number.isFinite(scaled) ||
    (type === 0 && (unit === 2 || unit === 3)) ||
    (type === 7 && (unit !== 2 || raw < 0)) ||
    ((type === 5 || type === 6) && unit !== 3)
  )
    throw Error("Unexpected sensor unit");
  return {
    type,
    unit,
    reading: [1, 5, 7].includes(unit) ? celsius(scaled) : scaled,
  };
}
export const sensors = (bytes: Uint8Array) => fields(bytes).list(1).map(sensor);
export function nanoFaults(flags: number) {
  const faults: [number, string][] = [
    [16, "water leak"],
    [32, "low water"],
    [64, "motor stuck"],
    [128, "heater over-temperature"],
    [256, "triac over-temperature"],
  ];
  return faults
    .filter(([mask]) => flags & mask)
    .map(([, reason]) => reason)
    .join(", ");
}
export function status(bytes: Uint8Array) {
  const f = fields(bytes[0] === 0 ? bytes.slice(2) : bytes);
  // The AN400 can send SYSTEM_ALERT_VECTOR as two bare varints.
  if ((bytes[0] !== 0 || bytes[1] === 27) && !f.list(2).length)
    return { water: undefined, alerts: f.num(2), previous: f.num(1) };
  const a = fields(f.list(2)[0]);
  return {
    water: sensor(f.list(1)[0]).reading,
    alerts: a.num(2),
    previous: a.num(1),
  };
}
