import { lossWatts, type MeasuredBath } from "./measuredBath";
import { fahrenheit, celsius } from "../temperature";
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
export type Options = {
  preview?: {
    bath: MeasuredBath;
    cooling: number;
    diffusivity: number;
    peaks: number[];
  };
  tuning?: { capMinutes: number; rampFraction: number };
  measuredBath?: MeasuredBath;
  initialBath?: number;
  target?: number;
  gap?: number;
  mode?: number;
  angle?: number;
  offset?: number;
  noise?: number;
  bias?: number;
  seed?: number;
  hint?: number;
  alpha?: number;
  unit?: "C" | "F";
  lossScale?: number;
  probeBias?: number;
  steak?: boolean;
  trace?: (
    t: number,
    set: number,
    bath: number,
    center: number,
    phase: Phase,
    state: ReturnType<typeof session>,
  ) => void;
};
export function simulate(
  { inch, start, litres, loss, boost, load, variant }: Scenario,
  method: "constant" | "baseline" | "planner",
  opts: Options = {},
) {
  const measured = opts.preview?.bath ?? opts.measuredBath;
  if (
    measured &&
    !opts.preview &&
    (litres !== measured.litres ||
      Math.abs(fahrenheit(opts.target ?? 55) - 130) > 1e-6)
  )
    throw Error("Measured bath expects a 10 L session targeting 130°F");
  const half = inch * 0.0127,
    n = Math.round(half / 0.0015),
    dx = half / n;
  let a = new Float64Array(n + 1).fill(start),
    b = a.slice();
  const target = opts.target ?? 55,
    alpha = opts.alpha ?? 1.3e-7;
  const round = (v: number) =>
    opts.unit === "F"
      ? (Math.floor(v * 18 + 320 + 1e-7) - 320) / 18
      : opts.unit === "C"
        ? Math.floor(v * 10 + 1e-7) / 10
        : v;
  const cfg = {
    target,
    steak: opts.steak,
    simulationTuning: opts.tuning,
    boost,
    diffusivity: opts.preview?.diffusivity,
    cooling:
      opts.preview?.cooling ??
      measured?.controllerRate ??
      (loss * (1 + 0.04 * (target - 60)) * 108) / 4184 / litres,
  };
  let set = method === "constant" ? target : cap(cfg),
    bath = opts.initialBath ?? round(set),
    peak = start,
    band = start,
    arrival = 0,
    exact = 0,
    ride = -1,
    held = -1,
    reason = "",
    maxError = 0,
    phase: Phase = method === "constant" ? "Hold" : "Boost",
    at = 0,
    core = start,
    cut = -1;
  const state = session(opts.initialBath !== undefined);
  let readings: number[] = [],
    poor = false;
  const gap = opts.gap ?? [0, 5, 30, 120][variant % 4],
    mode = opts.mode ?? variant % 3;
  // Simulated placement is known. Select the nearest embedded channel once.
  const locked =
    opts.steak || opts.preview
      ? Math.max(
          0,
          Math.min(
            5,
            Math.round(opts.offset ?? (variant % 5 === 4 ? -0.7 : 1)),
          ),
        )
      : undefined;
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
          (i - (opts.offset ?? (variant % 5 === 4 ? -0.7 : 1))) *
          0.007 *
          Math.sin(
            ((opts.angle ?? (variant % 5 === 3 ? 16 : 30)) * Math.PI) / 180,
          );
        const v = Math.abs(x) >= half ? bath : sample(x);
        return (
          v +
          (bath - v) *
            (opts.bias ?? 0.003 + 0.015 * (variant % 2)) *
            Math.exp(-t / 450) +
          (opts.noise ?? 0.035) * Math.sin(i * 3.2 + t + (opts.seed ?? 0))
        );
      });
      if (opts.steak || opts.preview)
        readings = readings.map((v) => Math.round(v * 20) / 20);
      core =
        locked === undefined
          ? Math.min(...readings.slice(0, 6))
          : readings[locked];
    }
    const prior = set;
    if (method !== "constant" && (t - at >= 30 || t >= 5400)) {
      if (phase !== "Hold") reason = t >= 5400 ? "timeout" : "dropout";
      set = target;
      phase = "Hold";
    }

    if (
      method !== "constant" &&
      phase !== "Hold" &&
      t % 10 === 0 &&
      t - at <= 10
    ) {
      const r = update(
        state,
        cfg,
        {
          time: t,
          bath:
            measured && opts.unit === "F"
              ? celsius(Math.round(fahrenheit(bath) * 10) / 10)
              : opts.steak || opts.preview
                ? Math.round(bath * 10) / 10
                : bath,
          t: readings,
          locked,
          readback: round(set),
        },
        phase,
        set,
        core,
        opts.probeBias === undefined
          ? undefined
          : Math.round((core + opts.probeBias) * 10) / 10,
        method,
        opts.hint,
      );
      phase = r.phase;
      set = r.set;
      poor = !!r.issue;
      if (r.issue) reason = r.issue;
      if (state.fit?.good && t % 30 === 0)
        maxError = Math.max(maxError, Math.abs(state.fit.center - a[0]));
    }
    if (set < prior) {
      cut = t;
      if (ride < 0) ride = t;
    }
    if (phase === "Hold" && held < 0) held = t;
    if (t % 30 === 0) opts.trace?.(t, round(set), bath, a[0], phase, state);
    const flux = (bath - a[n]) * 300;
    b[0] = a[0] + (2 * alpha * (a[1] - a[0])) / dx ** 2;
    for (let i = 1; i < n; i++)
      b[i] = a[i] + (alpha * (a[i - 1] + a[i + 1] - 2 * a[i])) / dx ** 2;
    b[n] = a[n] + (2 * alpha * ((a[n - 1] - a[n]) / dx + flux / 0.45)) / dx;
    [a, b] = [b, a];
    const drain =
      (opts.lossScale ?? 1) *
        (measured
          ? lossWatts(measured, fahrenheit(bath))
          : loss * Math.max(0, 1 + 0.04 * (bath - 60))) +
      flux * 0.04 * load;
    const power =
      mode === 1 && cut >= 0 && t - cut < 8
        ? 0
        : Math.min(
            measured?.effectiveWatts ?? 750,
            Math.max(
              0,
              drain +
                (round(set) - bath) * 4184 * litres * (mode === 2 ? 3 : 1),
            ),
          );
    bath += (power - drain) / (4184 * litres);
    if (opts.preview) {
      const peaks = opts.preview.peaks;
      for (let i = 0; i < a.length; i++)
        peaks[i] = Math.max(peaks[i] ?? start, a[i]);
    }
    peak = Math.max(peak, a[0]);
    band = Math.max(band, sample(half - 0.00635));
    if (!arrival && a[0] >= target - 1 / 1.8) arrival = t + 1;
    if (!exact && a[0] >= target) exact = t + 1;
  }
  return {
    minutes: arrival / 60,
    exact: exact ? exact / 60 : null,
    peak,
    band,
    poor,
    reason,
    ride: ride / 60,
    held: held / 60,
    maxError,
  };
}
