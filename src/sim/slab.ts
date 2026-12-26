import {
  initial,
  next,
  slope,
  type Point,
  type Stage,
} from "../control/Controller";
export function run(
  inches: number,
  start: number,
  litres: number,
  cooling: number,
  boost: number,
  offset = false,
  gap = 0,
) {
  const cfg = { target: 55, boost, cooling },
    half = inches * 0.0127,
    n = Math.round(half / 0.0015),
    dx = half / n;
  const alpha = 1.3e-7,
    k = 0.45,
    h = 300,
    room = 21,
    dt = 1;
  const loss = ((cooling / 108) * 4184 * litres) / (55 - room);
  let slab = new Float64Array(n + 1).fill(start),
    other = slab.slice();
  let measured = start,
    previousAt = 0;
  let set = initial(cfg),
    bath = set,
    stage: Stage = "Boost",
    peak = start,
    band = start,
    arrival = 0,
    points: Point[] = [];
  for (let t = 0; t <= 14400; t += dt) {
    const flux = (bath - slab[n]) * h;
    other[0] = slab[0] + (2 * dt * alpha * (slab[1] - slab[0])) / dx ** 2;
    for (let i = 1; i < n; i++)
      other[i] =
        slab[i] +
        (dt * alpha * (slab[i - 1] + slab[i + 1] - 2 * slab[i])) / dx ** 2;
    other[n] =
      slab[n] +
      (2 * dt * alpha * ((slab[n - 1] - slab[n]) / dx + flux / k)) / dx;
    [other, slab] = [slab, other];
    const load = loss * (bath - room) + flux * 0.04;
    bath +=
      (dt *
        (Math.min(
          750,
          Math.max(0, load + ((set - bath) * 4184 * litres) / dt),
        ) -
          load)) /
      (4184 * litres);
    peak = Math.max(peak, slab[0]);
    band = Math.max(band, slab[n - Math.round(0.005 / dx)]);
    if (!arrival && slab[0] >= 55 - 1 / 1.8) arrival = t + dt;
    if (t % 5 === 0 && !(t >= 300 && t < 300 + gap)) {
      measured =
        slab[offset ? Math.round(n * 0.25) : 0] + 0.04 * Math.sin(t * 1.32);
      previousAt = t;
    }
    if (boost && (t - previousAt >= 30 || t >= 5400)) {
      stage = "Hold";
      set = 55;
    }
    if (t % 10 === 0 && boost && stage !== "Hold") {
      const core = measured;
      points.push([t, core]);
      points = points.filter((p) => p[0] >= t - 120);
      const step = next(cfg, stage, set, core, slope(points));
      stage = step.stage;
      if (stage === "Hold" || set - step.set >= 0.5 / 1.8) set = step.set;
    }
  }
  return { arrival: arrival / 60, peak, band };
}
