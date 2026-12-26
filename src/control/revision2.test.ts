import { expect, it } from "vitest";
import { probe } from "../protocol/probe";
import { estimate, harmonics, weights, tauFor, profile } from "./Estimator";
import { session, update } from "./feedback";
import {
  cap,
  eta,
  plan,
  forecast,
  stepDown,
  qualityIssue,
  waterReminder,
} from "./Planner";
import { coolingAt, curve } from "./cooling";
import { simulate } from "../sim/revision2";
import { celsius } from "../protocol/nano";
it("unpacks all seven prediction bytes independently of extension data", () => {
  const buf = new Uint8Array(39);
  let bits =
    3n |
    (2n << 4n) |
    (1n << 6n) |
    (545n << 8n) |
    (65n << 18n) |
    (90123n << 28n) |
    (711n << 45n);
  for (let i = 23; i < 30; i++) {
    buf[i] = Number(bits & 255n);
    bits >>= 8n;
  }
  expect(probe(buf)).toMatchObject({
    prediction: 3,
    predictionMode: 2,
    predictionType: 1,
    predictionSetpoint: 54.5,
    heatStart: 6.5,
    secondsRemaining: 90123,
  });
  expect(probe(buf).estimatedCore).toBeCloseTo(51.1);
});
function data(time: number) {
  const tau = tauFor(38.1);
  const modes = weights.map(
    (w, i) => w * (4 - 60) * Math.exp((-time * harmonics[i] ** 2) / tau),
  );
  return {
    time,
    bath: 60,
    t: Array.from({ length: 8 }, (_, i) =>
      i === 7 ? 60 : time ? profile(modes, 60, Math.abs(i - 1) * 0.175) : 4,
    ),
  };
}
const cfg = { target: 55, boost: 10, cooling: 0.7 };
it("fits a synthetic angled probe without a thickness hint and rejects flat bath data", () => {
  const fit = estimate([data(0), data(900)]);
  expect(fit.good).toBe(true);
  expect(fit.inside).toBe(7);
  expect(fit.center).toBeCloseTo(data(900).t[1], 1);
  expect(fit.tau).toBeCloseTo(tauFor(38.1), 1);
  expect(fit.depth(6.35)).toBeGreaterThan(fit.center);
  expect(estimate([{ time: 0, t: Array(8).fill(60), bath: 60 }]).good).toBe(
    false,
  );
});
it("bounds both peaks when feasible, slows for lag and limits step size", () => {
  const fit = estimate([data(0), data(900)], 38.1);
  const p = plan(fit, cfg, "Boost", cap(cfg));
  expect(p.ramp).toBeLessThanOrEqual((0.8 * cfg.cooling) / 108);
  if (p.ok) {
    expect(p.peak + fit.uncertainty).toBeLessThanOrEqual(55 + 0.5 / 1.8);
    expect(p.band).toBeLessThanOrEqual(55 + 2 / 1.8);
  }
  expect(forecast(fit, cfg, cap(cfg), 5400, p.ramp).ok).toBe(false);
  expect(
    plan({ ...fit, bath: 65 }, cfg, "Ride down", 60, p.ramp).ramp,
  ).toBeLessThan(p.ramp);
  expect(stepDown(60, 55, p.ramp, 1)).toBe(60);
  expect(stepDown(60, 55, p.ramp, 200)).toBeCloseTo(60 - 0.5 / 1.8);
  expect(eta(22, 145, 100, 130)).toBeCloseTo(24.17, 1);
});
it("S11 persists uncertainty and disagreement for two minutes, then latches Hold", () => {
  expect(qualityIssue(119, 119)).toBe("");
  expect(qualityIssue(0, 120)).toContain("disagree");
  const s = session();
  for (let time = 0; time <= 120; time += 10) {
    const d = update(
      s,
      cfg,
      { time, bath: 60, t: [5, 60, 60, 60, 60, 60, 60, 60] },
      "Boost",
      cap(cfg),
      5,
      undefined,
      "baseline",
    );
    if (time === 120) {
      expect(d.phase).toBe("Hold");
      expect(d.set).toBe(55);
      expect(d.issue).toContain("uncertain");
    } else expect(d.issue).toBe("");
  }
  expect(update(s, cfg, data(300), "Hold", 55, 4, 4, "baseline").set).toBe(55);
});
it("S12 warns earlier for fan loss and fits a temperature-dependent cooling curve", () => {
  expect(waterReminder(4499, true)).toBe(false);
  expect(waterReminder(4500, true)).toBe(true);
  expect(waterReminder(7200, false)).toBe(true);
  const fit = curve(
    Array.from({ length: 181 }, (_, i) => [
      i * 10,
      celsius(145 - 0.14 * i + 0.0002 * i * i),
    ]),
  );
  const bath = {
    ...fit,
    litres: 10,
    container: "tub",
    lid: false,
    sleeve: false,
    fan: true,
  };
  expect(coolingAt(bath, 125)).toBeLessThan(coolingAt(bath, 140));
  expect(coolingAt(undefined, 130)).toBe(0.3);
});
it("runs all three controller paths against an independent slab", () => {
  for (const mode of ["constant", "baseline", "planner"] as const) {
    const r = simulate(
      {
        inch: 1,
        start: 21,
        litres: 12,
        loss: 200,
        boost: 18,
        load: 1,
        variant: 40,
      },
      mode,
    );
    expect(r.peak).toBeLessThan(55 + 1 / 1.8);
    expect(r.minutes).toBeGreaterThan(0);
  }
});
it("reaches the actual steak target in 45–60 min with strictly under 1°F overshoot", () => {
  for (const unit of ["C", "F"] as const) {
    const r = simulate(
      {
        inch: 1.5,
        start: celsius(40),
        litres: 10,
        loss: 375,
        boost: 12,
        load: 1,
        variant: 0,
      },
      "planner",
      { target: celsius(130), steak: true, hint: 38.1, unit, probeBias: 0 },
    );
    expect(r.exact).toBeGreaterThanOrEqual(45);
    expect(r.exact).toBeLessThanOrEqual(60);
    expect(r.peak).toBeLessThan(celsius(131));
    expect(r.reason).toBe("");
  }
});
it("ends boost when the fan delivers only half of the calibrated cooling", () => {
  const r = simulate(
    {
      inch: 1.5,
      start: celsius(40),
      litres: 10,
      loss: 375,
      boost: 12,
      load: 1,
      variant: 0,
    },
    "planner",
    {
      target: celsius(130),
      steak: true,
      hint: 38.1,
      unit: "C",
      probeBias: 0,
      lossScale: 0.5,
    },
  );
  expect(r.reason).toContain("fan");
  expect(r.peak).toBeLessThan(celsius(131));
});
