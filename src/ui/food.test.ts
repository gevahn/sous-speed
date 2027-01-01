import { it, expect } from "vitest";
import { cuts, choices } from "./food";
import { tauFor } from "../control/Estimator";
import { session, update } from "../control/feedback";
import { cap, evenLimit } from "../control/Planner";
import { celsius, fahrenheit } from "../temperature";

it("keeps center doneness fixed as the slider moves", () => {
  for (const boost of [8, 10, 18]) {
    const cfg = { boost, target: celsius(130), cooling: 1.5 };
    expect(fahrenheit(cap(cfg))).toBeCloseTo(130 + boost);
    expect(fahrenheit(evenLimit(cfg))).toBeCloseTo(131 + (boost - 8) / 2);
    expect(fahrenheit(cfg.target)).toBeCloseTo(130);
    expect(fahrenheit(cap({ ...cfg, steak: true }))).toBeLessThanOrEqual(142);
  }
});
it.each(cuts)("uses the $name diffusivity in the live estimator", (cut) => {
  const state = session();
  const cfg = {
    target: celsius(cut.preferred),
    diffusivity: cut.alpha,
    cooling: 0.8,
    boost: 10,
  };
  update(
    state,
    cfg,
    { time: 0, bath: 65, t: [5, 6, 8, 10, 12, 15, 22, 60] },
    "Hold",
    cfg.target,
    5,
    undefined,
    "planner",
    38.1,
  );
  const fit = state.fit!;
  expect(fit.tau).toBeCloseTo(tauFor(fit.mm, cut.alpha));
  if (cut.protein === "Chicken")
    expect(choices(cut).every((o) => o.f >= 165)).toBe(true);
});

it("extends the slider continuously from a constant bath through gentle boosts", () => {
  const target = celsius(134);
  for (let boost = 0; boost <= 8; boost++) {
    const cfg = { boost, target, cooling: 1 };
    expect(fahrenheit(cap(cfg))).toBeCloseTo(134 + boost);
    expect(fahrenheit(evenLimit(cfg))).toBeCloseTo(134 + boost / 8);
  }
});
