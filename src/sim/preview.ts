import { simulate } from "./revision2";
import { measuredBath, type MeasuredBath } from "./measuredBath";
import { coolingAt, type Bath } from "../control/cooling";
import type { Setup } from "../control/Controller";
import { celsius, fahrenheit, type Unit } from "../temperature";

export type PreviewInput = {
  cfg: Setup;
  inch: number;
  litres: number;
  unit: Unit;
  bath?: Bath;
  paired?: Bath;
  reference: boolean;
};
export const fanWatts = 100;
export function preview(input: PreviewInput) {
  const { cfg, inch, litres, unit, bath, paired, reference } = input;
  const alpha = cfg.diffusivity ?? 0.13;
  const model = (b?: Bath): MeasuredBath => ({
    ...measuredBath,
    litres,
    rate: b?.rate ?? cfg.cooling,
    gradient: b?.gradient ?? 0,
    controllerRate: b ? coolingAt(b, fahrenheit(cfg.target)) : cfg.cooling,
  });
  const current = reference ? measuredBath : model(bath);
  const extra = (fanWatts * 108) / (4184 * litres);
  const other = paired
    ? model(paired)
    : bath?.fan
      ? undefined
      : {
          ...current,
          rate: current.rate + extra,
          controllerRate: Math.min(3, current.controllerRate + extra),
        };
  function run(curve: MeasuredBath) {
    const peaks: number[] = [];
    const r = simulate(
      {
        inch,
        start: celsius(40),
        litres,
        load: 1,
        loss: 0,
        boost: cfg.boost,
        variant: 0,
      },
      "planner",
      {
        steak: cfg.steak,
        target: cfg.target,
        unit,
        probeBias: 0,
        hint: inch * 25.4,
        alpha: alpha * 1e-6,
        preview: {
          bath: curve,
          cooling: curve.controllerRate,
          diffusivity: alpha,
          peaks,
        },
      },
    );
    return {
      minutes: r.minutes,
      exact: r.exact,
      reason: r.reason,
      band: r.band,
      peaks,
      rate: curve.controllerRate,
    };
  }
  return { selected: run(current), alternate: other ? run(other) : undefined };
}
export type PreviewResult = ReturnType<typeof preview>;
