import { limit, type Setup } from "./Controller";
import { boundary, harmonics, weights, type Fit } from "./Estimator";
export type Phase = "Preheat" | "Boost" | "Ride down" | "Hold";
export const cap = (cfg: Setup) =>
  limit(
    cfg.target,
    Math.min(
      cfg.boost,
      cfg.cooling * (cfg.simulationTuning?.capMinutes ?? 15),
      cfg.steak ? 12 : Infinity,
    ),
  );
export const evenLimit = (cfg: Setup) =>
  cfg.target +
  (cfg.boost <= 8 ? cfg.boost / 8 : 1 + (cfg.boost - 8) * 0.5) / 1.8;
export function forecast(
  fit: Fit,
  cfg: Setup,
  top: number,
  hold: number,
  ramp: number,
  heating = 1 / 108,
) {
  const modes = fit.modes.slice(),
    step = 30,
    target = cfg.target;
  const layer = Math.max(0, fit.mm / 2 - 6.35) / (fit.mm / 2 + boundary);
  const factors = harmonics.map((m) => Math.cos((m * Math.PI * layer) / 2));
  const decay = harmonics.map((m) => Math.exp((-step * m * m) / fit.tau));
  const gain = decay.map(
    (d, i) => (weights[i] * (1 - d) * fit.tau) / (step * harmonics[i] ** 2),
  );
  let bath = fit.bath,
    peak = fit.center,
    band = fit.depth(6.35),
    arrival = 0,
    upper = fit.center + fit.uncertainty;
  const path = [bath];
  const end = Math.min(21600, hold + (top - target) / ramp + fit.tau * 6);
  for (let t = step; t <= end; t += step) {
    const set = Math.max(target, top - ramp * Math.max(0, t - hold));
    const next = Math.max(
      bath - ramp * step,
      Math.min(set, bath + step * heating),
    );
    let center = next,
      outer = next;
    for (let i = 0; i < modes.length; i++) {
      modes[i] = decay[i] * modes[i] + gain[i] * (bath - next);
      center += modes[i];
      outer += modes[i] * factors[i];
    }
    bath = next;
    if (t <= 1800) path.push(bath);
    peak = Math.max(peak, center);
    // Advance the fitted center's upper initial condition with the slowest mode.
    upper = Math.max(upper, center + fit.uncertainty * Math.exp(-t / fit.tau));
    band = Math.max(band, outer);
    if (!arrival && center >= target - 1 / 1.8) arrival = t;
  }
  return {
    peak,
    upper,
    band,
    arrival,
    path,
    ok: peak + fit.uncertainty <= target + 0.5 / 1.8 && band <= evenLimit(cfg),
  };
}
export function plan(
  fit: Fit,
  cfg: Setup,
  phase: Phase,
  prior: number,
  previousRamp = 0,
  lagReference: number | undefined = prior,
  heating = 1 / 108,
  early = false,
) {
  const maxRate =
    (Math.max(0.001, cfg.cooling) *
      (cfg.simulationTuning?.rampFraction ?? (cfg.steak ? 0.7 : 0.8))) /
    108;
  const lag = fit.bath - lagReference > 1 / 1.8;
  const ramp = Math.min(maxRate, previousRamp || maxRate) * (lag ? 0.75 : 1);
  const rate = Math.max(ramp, maxRate * 0.4);
  let low = 0,
    high = 5400;
  let ceiling = prior;
  // While still heating, find a reachable turnaround rather than assuming
  // the bath is already at the dial setting. Reserve one planning interval.
  if (
    early &&
    fit.good &&
    !lag &&
    fit.bath < prior - 0.4 &&
    prior > cfg.target
  ) {
    const feasible = (top: number) => {
      const travel = Math.max(0, (top - fit.bath) / heating);
      const p = forecast(fit, cfg, top, travel + 30, rate, heating);
      return p.upper <= cfg.target + 0.5 / 1.8 && p.band <= evenLimit(cfg);
    };
    if (!feasible(prior)) {
      let lo = Math.max(cfg.target, fit.bath),
        hi = prior;
      if (!feasible(lo)) ceiling = cfg.target;
      else {
        while (hi - lo > 0.05 / 1.8) {
          const mid = (lo + hi) / 2;
          if (feasible(mid)) lo = mid;
          else hi = mid;
        }
        if (prior - lo >= 0.2 / 1.8 || lo === cfg.target) ceiling = lo;
      }
    }
  }
  const approach =
    early &&
    fit.good &&
    phase === "Boost" &&
    !lag &&
    fit.bath < ceiling - 0.4 &&
    ceiling > cfg.target
      ? Math.max(0, (ceiling - fit.bath) / heating - 30)
      : 0;
  const immediate = forecast(fit, cfg, ceiling, approach, rate, heating);
  if (!approach && phase === "Boost" && fit.good && immediate.ok) {
    while (high - low > 30) {
      const mid = Math.floor((low + high) / 60) * 30;
      if (forecast(fit, cfg, ceiling, mid, rate, heating).ok) low = mid;
      else high = mid;
    }
  }
  const prediction = low
    ? forecast(fit, cfg, ceiling, low, rate, heating)
    : immediate;
  return {
    ...prediction,
    ceiling,
    ramp: rate,
    hold: low,
    lag,
    approach,
    ride: phase === "Ride down" || (!approach && low === 0),
  };
}
export function stepDown(
  prior: number,
  target: number,
  rate: number,
  elapsed: number,
) {
  const drop = rate * elapsed;
  if (drop < 0.2 / 1.8) return prior;
  return Math.max(target, prior - Math.min(0.5 / 1.8, drop));
}
export function eta(tau: number, bath: number, core: number, goal: number) {
  return bath > goal && goal > core
    ? tau * Math.log((bath - core) / (bath - goal))
    : 0;
}
export function waterReminder(seconds: number, fan: boolean) {
  return seconds >= 7200 || (seconds * (fan ? 400 : 200)) / 3600 >= 500;
}
export function qualityIssue(badSeconds: number, disagreementSeconds: number) {
  return disagreementSeconds >= 120
    ? "Probe estimates disagree. Check the probe angle."
    : badSeconds >= 120
      ? "Center estimate uncertain. Check the probe angle."
      : "";
}
