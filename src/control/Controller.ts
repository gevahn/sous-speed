import { celsius } from "../protocol/nano";
export type Stage = "Preheat" | "Boost" | "Taper" | "Hold";
export type Point = [number, number];
export function slope(points: Point[]) {
  if (points.length < 2) return 0;
  const t0 = points[0][0],
    mean = points.reduce((s, p) => s + p[0] - t0, 0) / points.length;
  let num = 0,
    den = 0;
  for (const [time, v] of points) {
    const x = time - t0 - mean;
    num += x * v;
    den += x * x;
  }
  return den ? num / den : 0;
}
export function limit(target: number, boost: number) {
  return Math.min(celsius(180), target + Math.min(25, boost) / 1.8);
}
export type Setup = {
  target: number;
  boost: number;
  cooling: number;
  steak?: boolean;
  calibration?: boolean;
  simulationTuning?: { capMinutes: number; rampFraction: number };
  cut?: string;
  diffusivity?: number;
};
export function initial({ target, boost, cooling }: Setup) {
  // Limit excess heat to a few minutes of passive cooling.
  return limit(
    target,
    Math.min(boost, Math.max(0.3, Math.min(1.5, cooling)) * 5),
  );
}
export function next(
  config: Setup,
  stage: Stage,
  prior: number,
  core: number,
  rate: number,
) {
  const { target, cooling } = config;
  const lead = 180 + 60 / Math.max(0.3, cooling);
  const predicted = core + lead * Math.max(0, rate);
  const cap = initial(config);
  if (stage === "Hold" || predicted >= target - 0.3)
    return { stage: "Hold" as Stage, set: target };
  const set = Math.min(prior, cap, target + 0.65 * (target - predicted));
  return {
    stage:
      stage === "Taper" || set < cap ? ("Taper" as Stage) : ("Boost" as Stage),
    set,
  };
}
export function valid(
  core: number,
  previous: number | undefined,
  mode: number,
  prediction: number,
) {
  return (
    !mode &&
    prediction > 0 &&
    core >= -20 &&
    core <= 100 &&
    (previous === undefined || Math.abs(previous - core) <= 5 / 1.8)
  );
}
export function guard(age: number, duration: number, hidden: boolean) {
  if (hidden) return "Page hidden";
  if (age >= 30) return "No valid probe reading for 30 seconds";
  if (duration >= 5400) return "90 minute boost limit reached";
  return "";
}
