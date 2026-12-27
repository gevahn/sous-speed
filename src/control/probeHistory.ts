import type { LogSample } from "../ble/probeUart";
import type { Checkpoint } from "./longCook";
import { tolerance } from "./longCook";

type Gap = { first: number; last: number; at: number };
export type ProbeHistory = {
  session: number;
  period: number;
  through: number;
  pending: Gap[];
  samples: (LogSample & { at: number })[];
  missing: number;
  warning?: string;
  retry?: boolean;
};
// A log record has no timestamp, session id or bath reading. Only join
// sequences bracketed by live statuses from the same thermometer session.
function uint(n: number) {
  return Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
}
function time(n: number) {
  return Number.isFinite(n) && n > 0 && n < 8e15;
}
export function validHistory(h: ProbeHistory) {
  return (
    !!h &&
    uint(h.session) &&
    h.session !== 0 &&
    uint(h.period) &&
    h.period > 0 &&
    h.period <= 65535 &&
    uint(h.through) &&
    uint(h.missing) &&
    (h.warning === undefined || typeof h.warning === "string") &&
    Array.isArray(h.pending) &&
    h.pending.every(
      (g) =>
        g &&
        uint(g.first) &&
        uint(g.last) &&
        g.first <= g.last &&
        g.last < h.through &&
        time(g.at),
    ) &&
    Array.isArray(h.samples) &&
    h.samples.every(
      (s) =>
        s &&
        uint(s.seq) &&
        time(s.at) &&
        Array.isArray(s.t) &&
        s.t.length === 8 &&
        s.t.every(Number.isFinite),
    )
  );
}
export function trackHistory(c: Checkpoint, b: Uint8Array, now: number) {
  if (b.length < 100 || (b[21] & 3) !== 0) return;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const session = v.getUint32(94, true),
    period = v.getUint16(98, true);
  const low = v.getUint32(0, true),
    high = v.getUint32(4, true);
  if (!session || !period || low > high) return;
  const h = c.history;
  if (!h) {
    c.history = {
      session,
      period,
      through: high,
      pending: [],
      samples: [],
      missing: 0,
    };
    return;
  }
  if (session !== h.session || period !== h.period || high < h.through) {
    h.warning = "Probe log session changed. History recovery stopped.";
    return;
  }
  if (h.warning) return;
  if (high > h.through + 1) {
    const first = h.through + 1;
    h.pending.push({
      first,
      last: high - 1,
      at: now - (high - first) * period,
    });
  }
  h.through = high;
  for (const g of h.pending) {
    if (g.first >= low) break;
    const skipped = Math.min(low, g.last + 1) - g.first;
    h.missing += skipped;
    g.first += skipped;
    g.at += skipped * period;
  }
  h.pending = h.pending.filter((g) => g.first <= g.last);
  return h;
}
export function pendingSamples(h: ProbeHistory) {
  return h.pending.reduce((sum, g) => sum + g.last - g.first + 1, 0);
}
// A batch commits only after all requested records pass CRC and range checks.
export function appendHistory(h: ProbeHistory, batch: LogSample[]) {
  const g = h.pending[0];
  if (
    !g ||
    !batch.length ||
    batch.length > g.last - g.first + 1 ||
    batch.some(
      (r, i) =>
        r.seq !== g.first + i ||
        r.t.length !== 8 ||
        !r.t.every(Number.isFinite),
    )
  )
    throw Error("Invalid history sequence");
  for (const r of batch) {
    h.samples.push({ ...r, at: g.at });
    g.first++;
    g.at += h.period;
  }
  if (g.first > g.last) h.pending.shift();
}
export function historyStats(c: Checkpoint) {
  let min = Infinity,
    max = -Infinity,
    outside = 0;
  for (const r of c.history?.samples ?? []) {
    const v = r.t[c.sensor];
    min = Math.min(min, v);
    max = Math.max(max, v);
    if (Math.abs(v - c.target) > tolerance + 1e-9) outside++;
  }
  return { min, max, outside };
}
export function historyCsv(c: Checkpoint) {
  const h = c.history!;
  return [
    "estimated_time,sequence,period_ms,T1_C,T2_C,T3_C,T4_C,T5_C,T6_C,T7_C,T8_C,locked_sensor,locked_C,target_C,in_band,bath_C,credited_seconds,source",
    ...h.samples.map((r) => {
      const v = r.t[c.sensor];
      return [
        new Date(r.at).toISOString(),
        r.seq,
        h.period,
        ...r.t,
        c.sensor + 1,
        v,
        c.target,
        Math.abs(v - c.target) <= tolerance + 1e-9,
        "",
        0,
        "probe log",
      ].join(",");
    }),
  ].join("\n");
}
