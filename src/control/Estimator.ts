// Fourier modes of a symmetric slab. The extrapolated boundary is k/h beyond the face.
export const SENSOR_PITCH_MM: number | null = null;
export type Reading = { time: number; bath: number; t: number[] };
export const alpha = 0.13; // mm²/s
export const boundary = 1.5;
export const harmonics = [1, 3, 5, 7, 9, 11];
export const weights = harmonics.map(
  (m, i) => (4 * (i % 2 ? -1 : 1)) / (Math.PI * m),
);
export const tauFor = (mm: number) =>
  (4 * (mm / 2 + boundary) ** 2) / (Math.PI ** 2 * alpha);
export function profile(modes: number[], bath: number, x: number) {
  let v = bath;
  for (let i = 0; i < modes.length; i++)
    v += modes[i] * Math.cos((harmonics[i] * Math.PI * x) / 2);
  return v;
}
export function estimate(history: Reading[], hint?: number) {
  const first = history[0],
    last = history[history.length - 1],
    age = last.time - first.time;
  const cold = (row: Reading) =>
    Math.min(...row.t.filter((v) => v >= -20 && v <= 100), row.bath);
  const seed = cold(first),
    observed = cold(last);
  const inside = last.t
    .map((v, i) => ({ v, i }))
    .filter(({ v }) => v >= -20 && v <= 100 && Math.abs(v - last.bath) > 0.45);
  let best = Infinity,
    mm = hint || 38.1,
    offset = 0,
    pitch = 0,
    start = seed,
    modes = weights.map((w) => w * (seed - last.bath));
  const candidates = [19, 25.4, 31, 38.1, 44, 50.8, 57, 64];
  if (hint && hint >= 15 && hint <= 75) candidates.push(hint);
  // Linearity lets us solve for initial temperature analytically for each geometry.
  for (const width of candidates) {
    const tau = tauFor(width),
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
    for (let center = -1; center <= 3; center += 0.5)
      for (let step = 4; step <= 20; step += 1) {
        let sum = 0,
          dot = 0,
          norm = 1.5;
        for (const { i, v } of inside) {
          const x = Math.round(Math.abs(i - center) * step);
          if (x > 40) {
            sum += 25;
            continue;
          }
          const r = v - grid[x];
          sum += r * r;
          dot += r * sensitivity[x];
          norm += sensitivity[x] ** 2;
        }
        const delta = Math.min(2, Math.max(-2, dot / norm));
        const pitchPenalty =
          SENSOR_PITCH_MM === null
            ? 0
            : Math.max(
                0,
                Math.abs((step * span) / 40 - SENSOR_PITCH_MM * 0.5) -
                  SENSOR_PITCH_MM * 0.08,
              ) ** 2;
        const score =
          pitchPenalty +
          sum -
          2 * delta * dot +
          norm * delta * delta +
          (hint ? 0.005 : 0.0001) * (width - (hint || 38.1)) ** 2;
        if (score < best) {
          best = score;
          mm = width;
          offset = center;
          pitch = (step * span) / 40;
          start = seed + delta;
          modes = base.map((v, m) => v + response[m] * delta);
        }
      }
  }
  const rmse = Math.sqrt(best / Math.max(1, inside.length)),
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
    mm,
    offset,
    pitch,
    start,
    modes,
    bath: last.bath,
    tau: tauFor(mm),
    center,
    uncertainty,
    good,
    rmse,
    depth,
    inside: inside.length,
  };
}
export type Fit = ReturnType<typeof estimate>;
