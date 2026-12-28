import type { LogSample } from "../ble/probeUart";
import type { Checkpoint } from "./longCook";
import { tolerance, totalTime } from "./longCook";
import { temperatures } from "../protocol/probe";

// Times are in phone milliseconds. Temperature pairs are the original
// Nano observations and forward predictions at the two interval boundaries.
type Interval = [
  from: number,
  to: number,
  water0: number,
  water1: number,
  model0: number,
  model1: number,
  counted: boolean,
];
type Gap = {
  first: number;
  last: number;
  at: number;
  left?: number;
  right?: number;
  aligned?: boolean;
};
type Recovered = LogSample & {
  at: number;
  bath?: number;
  model?: number;
  probeOnly?: number;
  credited?: number;
  replaced?: number;
};
export type ProbeHistory = {
  session: number;
  period: number;
  through: number;
  pending: Gap[];
  samples: Recovered[];
  trace?: Interval[];
  observedAt?: number;
  observedCore?: number;
  reviewedUntil?: number;
  sleepReviewedUntil?: number;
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
    (h.sleepReviewedUntil === undefined || time(h.sleepReviewedUntil)) &&
    (h.reviewedUntil === undefined || time(h.reviewedUntil)) &&
    (h.observedAt === undefined || time(h.observedAt)) &&
    (h.observedCore === undefined || Number.isFinite(h.observedCore)) &&
    (h.trace === undefined ||
      (Array.isArray(h.trace) &&
        h.trace.every(
          (r, i, rows) =>
            Array.isArray(r) &&
            r.length === 7 &&
            time(r[0]) &&
            time(r[1]) &&
            r[1] > r[0] &&
            r[1] - r[0] <= 15000 &&
            (!i || r[0] >= rows[i - 1][1]) &&
            r.slice(2, 6).every(Number.isFinite) &&
            typeof r[6] === "boolean",
        ))) &&
    Array.isArray(h.pending) &&
    h.pending.every(
      (g) =>
        g &&
        uint(g.first) &&
        uint(g.last) &&
        g.first <= g.last &&
        g.last < h.through &&
        (g.aligned === undefined || typeof g.aligned === "boolean") &&
        (g.left === undefined || Number.isFinite(g.left)) &&
        (g.right === undefined || Number.isFinite(g.right)) &&
        time(g.at),
    ) &&
    Array.isArray(h.samples) &&
    h.samples.every(
      (s) =>
        s &&
        uint(s.seq) &&
        [s.model, s.bath, s.replaced, s.credited, s.probeOnly].every(
          (x) => x === undefined || Number.isFinite(x),
        ) &&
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
  const current = temperatures(b.subarray(8, 21))[c.sensor];
  const h = c.history;
  if (!h) {
    c.history = {
      session,
      period,
      through: high,
      observedAt: now,
      observedCore: current,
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
    // The log carries sequence numbers, not a real-time clock. Check both
    // live anchors before using reconstructed times to alter the timer.
    const span = (high - h.through) * period;
    const aligned =
      h.observedAt !== undefined &&
      Math.abs(now - h.observedAt - span) <=
        period + Math.max(2000, span * 0.001);
    h.pending.push({
      first,
      last: high - 1,
      at: now - (high - first) * period,
      ...((h.trace?.length ||
        c.sleepAt !== undefined ||
        c.sleepWindows?.length) &&
      aligned
        ? { aligned: true, left: h.observedCore, right: current }
        : {}),
    });
  }
  if (high > h.through) {
    h.observedAt = now;
    h.observedCore = current;
  }
  h.through = high;
  for (const g of h.pending) {
    if (g.first >= low) break;
    const skipped = Math.min(low, g.last + 1) - g.first;
    h.missing += skipped;
    if (skipped) delete g.left;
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
export function appendHistory(
  h: ProbeHistory,
  batch: LogSample[],
  c: Checkpoint,
) {
  if (c.history !== h || h.warning) throw Error("Probe log session changed");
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
    const row: Recovered = { ...r, at: g.at };
    if (g.aligned) {
      const value = r.t[c.sensor];
      reconcile(
        c,
        h,
        row,
        g.left,
        value,
        g.first === g.last ? g.right : undefined,
      );
      g.left = value;
    }
    h.samples.push(row);
    g.first++;
    g.at += h.period;
  }
  if (g.first > g.last) h.pending.shift();
  c.completed = totalTime(c) >= c.hours * 3600000;
  // Process gaps in order. Completed portions are now represented by
  // the recovered rows and need not consume checkpoint space twice.
  if (h.reviewedUntil && h.trace) {
    let n = 0;
    while (n < h.trace.length && h.trace[n][1] <= h.reviewedUntil) n++;
    if (n) h.trace.splice(0, n);
  }
}
// Intersect consecutive probe records with monitored Nano intervals. Never
// extend either stream across a missing record, a pause, or an estimate boundary.
function reconcile(
  c: Checkpoint,
  h: ProbeHistory,
  row: Recovered,
  left: number | undefined,
  value: number,
  right: number | undefined,
) {
  const trace = h.trace ?? [];
  const valid = (v?: number): v is number =>
    v !== undefined && Number.isFinite(v) && v >= -20 && v <= 100;
  if (!valid(value)) return;
  const inside = (v: number) => Math.abs(v - c.target) <= tolerance + 1e-9;
  const start = row.at - (valid(left) ? h.period : 0);
  const end = row.at + (valid(right) ? h.period : 0);
  // Screen-off windows are closed before live/model timing restarts. Never
  // infer bath measurements, or bridge invalid/overwritten probe records.
  if (inside(value) && c.sleepWindows?.length) {
    const credit = (a: number, b: number, other: number) => {
      if (!inside(other)) return;
      for (const [from, to] of c.sleepWindows!) {
        const ms =
          Math.min(b, to) -
          Math.max(
            a,
            from,
            c.started,
            h.reviewedUntil ?? 0,
            h.sleepReviewedUntil ?? 0,
          );
        if (ms <= 0) continue;
        h.sleepReviewedUntil = Math.min(to, b);
        c.probeOnly = (c.probeOnly ?? 0) + ms;
        row.probeOnly = (row.probeOnly ?? 0) + ms;
        c.reached = true;
      }
    };
    if (valid(left)) credit(start, row.at, left);
    if (valid(right)) credit(row.at, end, right);
  }
  let lo = 0,
    hi = trace.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (trace[m][1] < start) lo = m + 1;
    else hi = m;
  }
  for (let i = lo; i < trace.length && trace[i][0] <= end; i++) {
    const [a, b, bath0, bath1, m0, m1, counted] = trace[i];
    if (a <= row.at && row.at <= b) {
      const fraction = (row.at - a) / (b - a);
      row.bath = bath0 + (bath1 - bath0) * fraction;
      row.model = m0 + (m1 - m0) * fraction;
    }
    const apply = (from: number, to: number, other: number) => {
      const stop = Math.min(b, to);
      const ms = stop - Math.max(a, from, h.reviewedUntil ?? 0, c.started);
      if (ms <= 0) return;
      const replaced = counted ? ms : 0;
      if (replaced > (c.estimated ?? 0)) return;
      const credited =
        inside(bath0) && inside(bath1) && inside(value) && inside(other)
          ? ms
          : 0;
      c.estimated = (c.estimated ?? 0) - replaced;
      c.verified += credited;
      if (credited) c.reached = true;
      row.replaced = (row.replaced ?? 0) + replaced;
      row.credited = (row.credited ?? 0) + credited;
      h.reviewedUntil = stop;
    };
    if (valid(left)) apply(start, row.at, left);
    if (valid(right)) apply(row.at, end, right);
  }
}

export function comparison(c: Checkpoint) {
  let n = 0,
    sum = 0,
    worst = 0,
    bias = 0,
    credited = 0,
    replaced = 0;
  for (const r of c.history?.samples ?? []) {
    credited += r.credited ?? 0;
    replaced += r.replaced ?? 0;
    if (r.model === undefined) continue;
    const error = r.model - r.t[c.sensor];
    n++;
    bias += error;
    sum += Math.abs(error);
    worst = Math.max(worst, Math.abs(error));
  }
  return {
    n,
    mean: n ? sum / n : 0,
    worst,
    bias: n ? bias / n : 0,
    credited,
    replaced,
  };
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
    "estimated_time,sequence,period_ms,T1_C,T2_C,T3_C,T4_C,T5_C,T6_C,T7_C,T8_C,locked_sensor,locked_C,target_C,in_band,model_C,model_minus_measured_C,replaced_estimated_seconds,bath_C,credited_seconds,source,probe_only_seconds",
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
        r.model ?? "",
        r.model === undefined ? "" : r.model - v,
        (r.replaced ?? 0) / 1000,
        r.bath ?? "",
        (r.credited ?? 0) / 1000,
        "probe log",
        (r.probeOnly ?? 0) / 1000,
      ].join(",");
    }),
  ].join("\n");
}
