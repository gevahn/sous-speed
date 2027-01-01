import { slope, type Point, type Setup } from "./Controller";
import { estimate, sampleInterval, type Fit, type Reading } from "./Estimator";
import {
  cap,
  evenLimit,
  plan,
  qualityIssue,
  stepDown,
  type Phase,
} from "./Planner";
// Only consider a warming handle together with the same warming core channel.
export function earlyImmersion(
  initial: number[],
  current: number[],
  index: number,
  bath: number,
) {
  const core = current[index],
    handle = current[7];
  return (
    Number.isInteger(index) &&
    index >= 0 &&
    index < 6 &&
    [initial[index], initial[7], core, handle, bath].every(
      (v) => Number.isFinite(v) && v >= -20 && v <= 100,
    ) &&
    core - initial[index] >= 5 / 1.8 &&
    handle - initial[7] >= 20 / 1.8 &&
    handle - core >= 15 / 1.8 &&
    Math.abs(bath - handle) <= 20 / 1.8
  );
}
export function session(early = false) {
  return {
    early,
    bathPoints: [] as Point[],
    heating: 1 / 108,
    history: [] as Reading[],
    points: [] as Point[],
    lastStep: 0,
    rate: 0,
    initial: undefined as number | undefined,
    loweredAt: undefined as number | undefined,
    fit: undefined as Fit | undefined,
    forecast: undefined as ReturnType<typeof plan> | undefined,
    bad: -1,
    disagree: -1,
  };
}
export type Feedback = ReturnType<typeof session>;
export function update(
  state: Feedback,
  cfg: Setup,
  row: Reading,
  phase: Phase,
  set: number,
  core: number,
  probe: number | undefined,
  method: "baseline" | "planner",
  hint?: number,
) {
  const t = row.time;
  state.initial ??= set;
  // Only compare a post-drop bath sample with a confirmed, matching Nano setpoint.
  const applied =
    row.readback !== undefined &&
    Math.abs(row.readback - set) <= 0.101 &&
    row.readback < state.initial - 0.101;
  if (applied) state.loweredAt ??= t;
  const tracking =
    applied &&
    state.loweredAt !== undefined &&
    (row.bathTime ?? t) - state.loweredAt >= 10;
  const lagReference = tracking ? row.readback! : Infinity;
  state.points.push([t, core]);
  state.points = state.points.filter((p) => p[0] >= t - 120);
  if (state.early) {
    const at = row.bathTime ?? t;
    if (!state.bathPoints.length || at > state.bathPoints.at(-1)![0]) {
      state.bathPoints.push([at, row.bath]);
      state.bathPoints = state.bathPoints.filter((p) => at - p[0] <= 90);
      // The forecast defaults to 1°F/min. Don't assume a slower rise
      // when a cold load briefly depresses the bath or the Nano throttles.
      if (at - state.bathPoints[0][0] >= 20)
        state.heating = Math.max(1 / 108, slope(state.bathPoints));
    }
  }
  const history = state.history;
  if (
    !history.length ||
    t - history.at(-1)!.time >= sampleInterval(state.fit, history)
  ) {
    history.push(row);
    const fit = estimate(history, hint, cfg.diffusivity);
    state.fit = fit;
    // Compare readings from the same instant. Fits are held between updates
    // and can lag a rapidly warming probe by up to thirty seconds.
    if (Number.isFinite(probe) && Math.abs(fit.center - probe!) > 1.5 / 1.8)
      state.disagree = state.disagree < 0 ? t : state.disagree;
    else state.disagree = -1;
    if (!fit.good) state.bad = state.bad < 0 ? t : state.bad;
    else state.bad = -1;
    if (phase !== "Hold") {
      const p = plan(
        fit,
        cfg,
        phase,
        set,
        state.rate,
        lagReference,
        state.heating,
        state.early,
      );
      state.rate = p.ramp;
      state.forecast = p;
      if (method === "planner" && p.ceiling < set) {
        set = p.ceiling;
        state.lastStep = t;
        if (set <= cfg.target) phase = "Hold";
      }
      // A gradual descent cannot rescue a peak already above the limit.
      // Stop requesting extra heat instead of walking down by tiny steps.
      if (
        method === "planner" &&
        fit.good &&
        !p.lag &&
        !p.ok &&
        (p.peak > cfg.target + 0.5 / 1.8 || p.band > evenLimit(cfg))
      ) {
        return {
          phase: "Hold" as Phase,
          set: cfg.target,
          issue:
            "Projected peak exceeds the cooking goal. Check cooling and the fan.",
        };
      }
      if (
        t >= 30 &&
        method === "planner" &&
        p.ride &&
        phase === "Boost" &&
        !(state.early && !fit.good && row.bath < cfg.target)
      ) {
        phase = "Ride down";
        state.lastStep = t;
      }
    }
  }
  if (
    state.early &&
    method === "planner" &&
    core >= cfg.target &&
    set > cfg.target
  )
    return {
      phase: "Hold" as Phase,
      set: cfg.target,
      issue: "",
    };
  if (!Number.isFinite(probe)) state.disagree = -1;
  const issue =
    phase === "Ride down" && row.bath - lagReference > 1 / 1.8
      ? "Bath is lagging the ramp. Check the fan and add ice gradually."
      : phase === "Hold"
        ? ""
        : qualityIssue(
            state.bad < 0 ? 0 : t - state.bad,
            state.disagree < 0 ? 0 : t - state.disagree,
          );
  if (issue || phase === "Hold")
    return { issue, phase: "Hold" as Phase, set: cfg.target };
  const projected = core + 300 * slope(state.points);
  const desired =
    method === "planner"
      ? cfg.target
      : Math.min(cap(cfg), cfg.target + Math.max(0, cfg.target - projected));
  if (method === "baseline" && phase === "Boost" && desired < set - 0.2 / 1.8) {
    phase = "Ride down";
    state.lastStep = t;
  }
  if (phase === "Ride down" && t - state.lastStep >= 10) {
    const lower = stepDown(set, cfg.target, state.rate, t - state.lastStep);
    const next =
      method === "baseline" ? Math.min(set, Math.max(desired, lower)) : lower;
    if (next === cfg.target || set - next >= 0.2 / 1.8 - 1e-8) {
      set = next;
      state.lastStep = t;
    }
    if (set <= cfg.target) phase = "Hold";
  }
  return { phase, set, issue };
}
