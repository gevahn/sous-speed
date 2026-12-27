import { coreIndex } from "./core";
// Fourier modes of a symmetric slab. The extrapolated boundary is k/h beyond the face.
export const SENSOR_PITCH_MM: number | null = null;
export type Reading = {
  time: number;
  bath: number;
  t: number[];
  meatCount?: number;
  locked?: number;
  readback?: number;
  bathTime?: number;
};
export function observedCore(row: Reading) {
  const i = coreIndex(row.t, row.meatCount, row.locked);
  if (i < 0) throw Error("No usable in-meat temperature");
  return row.t[i];
}
export const alpha = 0.13; // mm²/s
export const boundary = 1.5;
export const harmonics = [1, 3, 5, 7, 9, 11];
export const weights = harmonics.map(
  (m, i) => (4 * (i % 2 ? -1 : 1)) / (Math.PI * m),
);
export const tauFor = (mm: number, diffusivity = alpha) =>
  (4 * (mm / 2 + boundary) ** 2) / (Math.PI ** 2 * diffusivity);
export function profile(modes: number[], bath: number, x: number) {
  let v = bath;
  for (let i = 0; i < modes.length; i++)
    v += modes[i] * Math.cos((harmonics[i] * Math.PI * x) / 2);
  return v;
}
// Exact first-mode response to a linearly changing bath over this interval.
export function advanceWarmCore(
  core: number,
  from: number,
  to: number,
  seconds: number,
  tau: number,
) {
  const dt = seconds / tau;
  if (dt <= 0) return core;
  return (
    to + (core - from) * Math.exp(-dt) + (from - to) * (-Math.expm1(-dt) / dt)
  );
}
// A cook joined in progress already has warm outer layers. Approximate the
// remaining deficit with the slowest spatial mode, then integrate the measured
// bath changes. Fit elapsed heating, not an invented insertion temperature.
export function warmFit(
  history: Reading[],
  hint: number | undefined,
  diffusivity = alpha,
) {
  const rows = history.slice(-13),
    first = rows[0],
    last = rows[rows.length - 1];
  const cores = rows.map(observedCore);
  const inside = last.t
    .slice(0, last.meatCount ?? 6)
    .filter((v) => v >= -20 && v <= 100);
  const center = cores[cores.length - 1];
  let tau = tauFor(hint || 38.1, diffusivity);
  // Regress core change on integrated bath-to-core difference over each interval.
  // Reserve the most recent interval as an independent check before trusting the fit.
  let xy = 0,
    xx = 0;
  for (let i = 1; i < rows.length - 1; i++) {
    const a = rows[i - 1],
      b = rows[i];
    const x =
      ((b.time - a.time) * (a.bath + b.bath - cores[i - 1] - cores[i])) / 2;
    xx += x * x;
    xy += x * (cores[i] - cores[i - 1]);
  }
  const inferred = xy > 0 ? xx / xy : Infinity;
  const bounded =
    inferred >= tauFor(10, diffusivity) && inferred <= tauFor(75, diffusivity);
  if (bounded) tau = inferred;
  const mm = Math.PI * Math.sqrt(diffusivity * tau) - 2 * boundary;
  let sum = 0,
    latestError = 0;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1],
      b = rows[i];
    const predicted = advanceWarmCore(
      cores[i - 1],
      a.bath,
      b.bath,
      b.time - a.time,
      tau,
    );
    latestError = Math.abs(predicted - cores[i]);
    sum += latestError ** 2;
  }
  const rmse = Math.sqrt(sum / Math.max(1, rows.length - 1));
  const uncertainty = Math.max(0.2 + rmse * 0.5, latestError, bounded ? 0 : 1);
  const good =
    bounded &&
    rows.length >= 3 &&
    (last.time - first.time >= 60 ||
      (rows.length >= 4 && last.time - first.time >= 30)) &&
    inside.length >= 3 &&
    center < last.bath &&
    uncertainty <= 0.5 &&
    rmse < 0.8;
  const modes = harmonics.map((_, i) => (i ? 0 : center - last.bath));
  const depth = (distance: number) =>
    profile(
      modes,
      last.bath,
      Math.max(0, mm / 2 - distance) / (mm / 2 + boundary),
    );
  return {
    source: "warm" as const,
    mm,
    offset: coreIndex(last.t, last.meatCount, last.locked),
    pitch: 0,
    start: cores[0],
    modes,
    bath: last.bath,
    tau,
    center,
    uncertainty,
    good,
    rmse,
    depth,
    inside: inside.length,
  };
}
export function sampleInterval(
  fit: { source: string } | undefined,
  history: Reading[],
) {
  return fit?.source === "warm" && history.length < 4 ? 10 : 30;
}
export function estimate(
  history: Reading[],
  hint?: number,
  diffusivity = alpha,
) {
  const first = history[0],
    last = history[history.length - 1],
    age = last.time - first.time;
  const seed = observedCore(first),
    observed = observedCore(last);
  const embedded = first.t
    .slice(0, first.meatCount ?? 6)
    .filter((v) => v >= -20 && v <= 100 && first.bath - v > 1);
  if (embedded.length >= 3 && Math.max(...embedded) - Math.min(...embedded) > 3)
    return warmFit(history, hint, diffusivity);
  const inside = last.t
    .slice(0, last.meatCount)
    .map((v, i) => ({ v, i }))
    .filter(({ v }) => v >= -20 && v <= 100 && Math.abs(v - last.bath) > 0.45);
  let error = Infinity,
    best = Infinity,
    mm = hint || 38.1,
    offset = 0,
    pitch = 0,
    start = seed,
    modes = weights.map((w) => w * (seed - last.bath));
  const candidates = [19, 25.4, 31, 38.1, 44, 50.8, 57, 64];
  if (hint && hint >= 15 && hint <= 75) {
    if (!candidates.includes(hint)) candidates.push(hint);
    // Effective width can change with diffusivity; resolve it once the core starts warming.
    if (age >= 300)
      for (let i = -10; i <= 10; i++) if (i) candidates.push(hint + i * 0.5);
  }
  // Linearity lets us solve for initial temperature analytically for each geometry.
  for (const width of candidates) {
    const tau = tauFor(width, diffusivity),
      span = width / 2 + boundary;
    const base = weights.map((w) => w * (seed - first.bath));
    for (let k = 1; k < history.length; k++) {
      const prev = history[k - 1],
        row = history[k];
      for (let m = 0; m < base.length; m++) {
        const d = ((row.time - prev.time) * harmonics[m] ** 2) / tau;
        base[m] =
          base[m] * Math.exp(-d) +
          weights[m] *
            (prev.bath - row.bath) *
            (d > 0 ? -Math.expm1(-d) / d : 1);
      }
    }
    const response = weights.map(
      (w, m) => w * Math.exp((-age * harmonics[m] ** 2) / tau),
    );
    const grid = Array.from({ length: 41 }, (_, i) =>
      profile(base, last.bath, i / 40),
    );
    const sensitivity = grid.map((_, i) => profile(response, 0, i / 40));

    let bestStep = 0,
      bestCenter = 0,
      local = Infinity;
    function candidate(center: number, step: number) {
      if (step < 2 || step > 20 || center < -1) return;
      if (last.locked !== undefined && Math.abs(center - last.locked) > 0.5)
        return;
      let sum = 0,
        dot = 0,
        norm = 1.5;
      for (const { i, v } of inside) {
        const x = Math.abs(i - center) * step;
        if (x > 40) {
          sum += 25;
          continue;
        }
        const j = Math.min(39, Math.floor(x)),
          u = x - j;
        const r = v - grid[j] * (1 - u) - grid[j + 1] * u;
        const d = sensitivity[j] * (1 - u) + sensitivity[j + 1] * u;
        sum += r * r;
        dot += r * d;
        norm += d * d;
      }
      const delta = Math.max(-2, Math.min(2, dot / norm));
      const pitchPenalty =
        SENSOR_PITCH_MM === null
          ? 0
          : Math.max(
              0,
              Math.abs((step * span) / 40 - SENSOR_PITCH_MM * 0.5) -
                SENSOR_PITCH_MM * 0.08,
            ) ** 2;
      const residual = sum - 2 * delta * dot + norm * delta * delta;
      // Regularize only the geometry search. Data residuals determine fit quality.
      const score =
        residual +
        pitchPenalty +
        (hint ? 0.035 : 0.0001) * (width - (hint || 38.1)) ** 2 +
        0.15 * (center - (last.locked ?? 1)) ** 2;
      if (score < local) {
        local = score;
        bestStep = step;
        bestCenter = center;
      }
      if (score < best) {
        best = score;
        error = residual;
        mm = width;
        offset = center;
        pitch = (step * span) / 40;
        start = seed + delta;
        modes = base.map((v, m) => v + response[m] * delta);
      }
    }
    // Anchor an additional search at the outermost in-food channel. A coarse
    // pitch grid can miss a narrow minimum at the steep surface gradient.
    const outer = inside.at(-1);
    if (outer && outer.i > 0) {
      let x = 1;
      while (x < 40 && grid[x] < outer.v) x++;
      const position =
        x -
        1 +
        Math.max(
          0,
          Math.min(
            1,
            (outer.v - grid[x - 1]) / Math.max(0.0001, grid[x] - grid[x - 1]),
          ),
        );
      for (let c = -1; c <= Math.min(3, outer.i - 0.25); c += 0.125) {
        const step = position / (outer.i - c);
        if (step >= 2 && step <= 20) candidate(c, step);
      }
    }
    for (
      let center = last.locked === undefined ? -1 : last.locked - 0.5;
      center <= (last.locked === undefined ? 3 : last.locked + 0.5);
      center += 0.5
    )
      for (let step = 4; step <= 20; step++) candidate(center, step);
    if (hint === width || local < best + 3) {
      for (const scale of [0.2, 0.04, 0.008]) {
        const c = bestCenter,
          s = bestStep;
        for (let i = -3; i <= 3; i++)
          for (let j = -4; j <= 4; j++) candidate(c + i * scale, s + j * scale);
      }
    }
  }
  const rmse = Math.sqrt(error / Math.max(1, inside.length)),
    model = profile(modes, last.bath, 0);
  const uncertainty =
    0.09 +
    rmse * 0.25 +
    Math.abs(model - observed) * 0.12 +
    (offset < 0 ? 0.9 : 0);
  const good =
    age >= 30 && inside.length >= 3 && rmse < 0.8 && uncertainty <= 0.5;
  const center = good ? model : observed;
  const depth = (mmFromFace: number) =>
    profile(
      modes,
      last.bath,
      Math.max(0, mm / 2 - mmFromFace) / (mm / 2 + boundary),
    );
  return {
    source: "slab" as const,
    mm,
    offset,
    pitch,
    start,
    modes,
    bath: last.bath,
    tau: tauFor(mm, diffusivity),
    center,
    uncertainty,
    good,
    rmse,
    depth,
    inside: inside.length,
  };
}
export type Fit = ReturnType<typeof estimate>;
