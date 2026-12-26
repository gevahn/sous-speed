import { simulate, type Options } from "./revision2";
import { measuredBath } from "./measuredBath";
import { celsius as C, fahrenheit as F } from "../temperature";
export const candidate = { capMinutes: 21, rampFraction: 0.9 };
export type Strategy = "current" | "candidate" | "constant";
export function steakRun(
  strategy: Strategy,
  options: Options = {},
  boost = 12,
) {
  const trace: number[][] = [];
  const result = simulate(
    {
      inch: 1.5,
      start: C(40),
      litres: 10,
      loss: 375,
      boost,
      load: 1,
      variant: 0,
    },
    strategy === "constant" ? "constant" : "planner",
    {
      steak: true,
      measuredBath,
      target: C(130),
      unit: "F",
      hint: 38.1,
      probeBias: 0,
      tuning: strategy === "candidate" ? candidate : undefined,
      trace: (t, set, bath, center) => trace.push([t, bath, center, set]),
      ...options,
    },
  );
  return {
    ...result,
    trace,
    goal:
      result.exact !== null &&
      result.exact >= 45 &&
      result.exact <= 60 &&
      F(result.peak) < 131 &&
      !result.reason,
  };
}
