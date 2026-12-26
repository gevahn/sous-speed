import { session, update } from "../control/feedback";
import { cap, type Phase } from "../control/Planner";
export type Scenario = {
  inch: number;
  start: number;
  litres: number;
  loss: number;
  boost: number;
  load: number;
  variant: number;
};
export function simulate(
  { inch, start, litres, loss, boost, load, variant }: Scenario,
  method: "constant" | "baseline" | "planner",
) {
  const half = inch * 0.0127,
    n = Math.round(half / 0.0015),
    dx = half / n;
  let a = new Float64Array(n + 1).fill(start),
    b = a.slice();
  const cfg = {
    target: 55,
    boost,
    cooling: (loss * 0.8 * 108) / 4184 / litres,
  };
  let set = method === "constant" ? 55 : cap(cfg),
    bath = set,
    peak = start,
    band = start,
    arrival = 0,
    phase: Phase = "Boost",
    at = 0,
    core = start,
    cut = -1;
  const state = session();
  let readings: number[] = [],
    poor = false;
  const gap = [0, 5, 30, 120][variant % 4],
    mode = variant % 3;
  const sample = (x: number) => {
    const j = Math.min(n - 0.00001, Math.abs(x) / dx),
      i = Math.floor(j);
    return a[i] + (a[i + 1] - a[i]) * (j - i);
  };
  for (let t = 0; t <= 14400; t++) {
    if (t % 5 === 0 && !(t >= 600 && t < 600 + gap)) {
      at = t;
      readings = Array.from({ length: 8 }, (_, i) => {
        const x =
          (i - (variant % 5 === 4 ? -0.7 : 1)) *
          0.007 *
          Math.sin(((variant % 5 === 3 ? 16 : 30) * Math.PI) / 180);
        const v = x >= half ? bath : sample(x);
        return (
          v +
          (bath - v) * (0.003 + 0.015 * (variant % 2)) * Math.exp(-t / 450) +
          0.035 * Math.sin(i * 3.2 + t)
        );
      });
      core = Math.min(...readings);
    }
    const prior = set;
    if (t - at >= 30 || t >= 5400) {
      set = 55;
      phase = "Hold";
    }

    if (method !== "constant" && phase !== "Hold" && t % 10 === 0) {
      const r = update(
        state,
        cfg,
        { time: t, bath, t: readings },
        phase,
        set,
        core,
        undefined,
        method,
      );
      phase = r.phase;
      set = r.set;
      poor = !!r.issue;
    }
    if (set < prior) cut = t;
    const flux = (bath - a[n]) * 300;
    b[0] = a[0] + (2 * 1.3e-7 * (a[1] - a[0])) / dx ** 2;
    for (let i = 1; i < n; i++)
      b[i] = a[i] + (1.3e-7 * (a[i - 1] + a[i + 1] - 2 * a[i])) / dx ** 2;
    b[n] = a[n] + (2 * 1.3e-7 * ((a[n - 1] - a[n]) / dx + flux / 0.45)) / dx;
    [a, b] = [b, a];
    const drain =
      loss * Math.max(0, 1 + 0.04 * (bath - 60)) + flux * 0.04 * load;
    const power =
      mode === 1 && cut >= 0 && t - cut < 8
        ? 0
        : Math.min(
            750,
            Math.max(
              0,
              drain + (set - bath) * 4184 * litres * (mode === 2 ? 3 : 1),
            ),
          );
    bath += (power - drain) / (4184 * litres);
    peak = Math.max(peak, a[0]);
    band = Math.max(band, sample(half - 0.00635));
    if (!arrival && a[0] >= 55 - 1 / 1.8) arrival = t + 1;
  }
  return { minutes: arrival / 60, peak, band, poor };
}
