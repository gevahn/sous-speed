import { slope, type Point, type Setup } from "./Controller";
import { estimate, sampleInterval, type Fit, type Reading } from "./Estimator";
import { cap, plan, qualityIssue, stepDown, type Phase } from "./Planner";
export function session() {
  return {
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
      const p = plan(fit, cfg, phase, set, state.rate, lagReference);
      state.rate = p.ramp;
      state.forecast = p;
      if (t >= 30 && method === "planner" && p.ride && phase === "Boost") {
        phase = "Ride down";
        state.lastStep = t;
      }
    }
  }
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
