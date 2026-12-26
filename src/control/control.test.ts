import { expect, it } from "vitest";
import {
  guard,
  initial,
  limit,
  next,
  valid,
  slope,
  type Stage,
} from "./Controller";
import { run } from "../sim/slab";
import { celsius } from "../protocol/nano";
it("keeps arbitrary histories capped and nonincreasing", () => {
  for (let i = 0; i < 300; i++) {
    const cfg = {
      target: Math.random() * celsius(180),
      boost: Math.random() * 50,
      cooling: Math.random() * 2,
    };
    let stage: Stage = "Boost",
      set = initial(cfg);
    expect(limit(cfg.target, cfg.boost)).toBeLessThanOrEqual(
      Math.min(
        celsius(180),
        cfg.target + 25 / 1.8,
        cfg.target + cfg.boost / 1.8,
      ),
    );
    for (let k = 0; k < 30; k++) {
      const step = next(
        cfg,
        stage,
        set,
        Math.random() * 90,
        Math.random() * 0.1,
      );
      expect(step.set).toBeLessThanOrEqual(set);
      expect(step.set).toBeGreaterThanOrEqual(cfg.target);
      if (stage === "Hold") expect(step.stage).toBe("Hold");
      stage = step.stage;
      set = step.set;
    }
  }
});
it("rejects jumps and invalid probe states; enforces time and visibility limits", () => {
  expect(valid(53, 50, 0, 1)).toBe(false);
  expect(valid(52, 50, 0, 0)).toBe(false);
  expect(valid(52, 50, 1, 1)).toBe(false);
  expect(valid(52, 50, 0, 1)).toBe(true);
  expect(guard(29, 5399, false)).toBe("");
  expect(guard(30, 0, false)).toMatch(/probe/);
  expect(guard(1, 5400, false)).toMatch(/90/);
  expect(guard(1, 0, true)).toMatch(/hidden/);
  expect(
    slope([
      [100, 62],
      [160, 61],
      [220, 60],
    ]),
  ).toBeCloseTo(-1 / 60);
});
it("checks slab model extremes against a constant bath", () => {
  for (const d of [1, 2])
    for (const c of [0.3, 1.5]) {
      const boosted = run(d, 4, 8, c, 25),
        base = run(d, 4, 8, c, 0);
      expect(boosted.arrival).toBeGreaterThan(0);
      expect(boosted.arrival).toBeLessThan(base.arrival);
      expect(boosted.peak).toBeLessThanOrEqual(55 + 1 / 1.8);
    }
});
