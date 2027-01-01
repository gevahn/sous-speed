import { simulate } from "../sim/revision2";
import { it, expect } from "vitest";
import { coldest, CoreTracker } from "./core";
import { probe } from "../protocol/probe";
import { estimate, type Reading } from "./Estimator";
import { earlyImmersion, session, update } from "./feedback";
import { guard } from "./Controller";

it("chooses the coldest interior channel even when the firmware and exterior are colder candidates", () => {
  const frame = new Uint8Array(30);
  let packed = 0n;
  for (const v of [45, 41, 39, 40, 32, 34, 18, 15].reverse())
    packed = (packed << 13n) + BigInt((20 + v) * 20);
  for (let i = 8; i <= 20; i++) {
    frame[i] = Number(packed & 255n);
    packed >>= 8n;
  }
  frame[22] = (3 << 4) | (3 << 6);
  expect(probe(frame)).toMatchObject({
    reportedCore: 0,
    core: 4,
    meatCount: 6,
  });
  expect(probe(frame, 2).core).toBe(2);
  expect(probe(frame, 0).core).toBe(0);
  frame[22] = 1 << 4;
  expect(probe(frame, 4).core).toBe(-1);
  expect(probe(frame).core).toBe(2);
  expect(coldest([NaN, 120, 46, 40], 3)).toBe(2);
  expect(coldest([NaN, 120])).toBe(-1);
});
it("requires a stable new baseline after a jump and never extends freshness on a rejected reading", () => {
  const c = new CoreTracker();
  expect(c.read(42, 0, 2, 0)).toBe(true);
  expect(c.read(45, 0, 2, 5000)).toBe(false);
  expect(c.read(46, 0, 2, 10000)).toBe(false);
  expect(c.at).toBe(0);
  expect(c.read(46.2, 0, 2, 15000)).toBe(true);
  expect(c.reacquired).toBe(true);
  expect(c.value).toBe(46.2);
  for (let t = 20; t <= 45; t += 5)
    expect(c.read(50, t % 2, 0, t * 1000)).toBe(false);
  expect(guard((45000 - c.at) / 1000, 1, false)).toContain("30 seconds");
});
it("discards a one-packet spike and cannot confirm unstable readings", () => {
  const c = new CoreTracker();
  c.read(35, 0, 2, 0);
  expect(c.read(56, 0, 2, 5000)).toBe(false);
  expect(c.read(35.1, 0, 2, 10000)).toBe(true);
  expect(c.reacquired).toBe(false);
  for (let i = 1; i <= 6; i++)
    expect(c.read(i % 2 ? 50 : 56, 0, 2, 10000 + i * 5000)).toBe(false);
  expect(c.at).toBe(10000);
});
it("requires the entire reacquisition window to agree, not just adjacent pairs", () => {
  const c = new CoreTracker();
  c.read(30, 0, 2, 0);
  for (let i = 1; i <= 6; i++)
    expect(c.read(40 + i * 2, 0, 2, i * 5000)).toBe(false);
  expect(c.at).toBe(0);
});

it("compares probe and estimator at matching times while the core heats rapidly", () => {
  const s = session(),
    cfg = { target: 54, boost: 10, cooling: 0.56 };
  for (const time of [0, 10, 20, 30, 40, 50]) {
    const core = 60 - 40 * Math.exp(-time / 200);
    update(
      s,
      cfg,
      { time, bath: 60, t: [core, 45, 48, 50, 52, 55] },
      "Boost",
      58,
      core,
      core,
      "planner",
    );
    expect(s.disagree).toBe(-1);
  }
});

it("detects a nonuniform entry even if the locked sensor is warmer than another tip sensor", () => {
  const row = { time: 0, bath: 60, locked: 2, t: [20, 29, 30, 31, 32, 32] };
  expect(estimate([row])).toMatchObject({
    source: "warm",
    center: 30,
    offset: 2,
  });
});
it("does not declare lag before a confirmed descent and a subsequent bath sample", () => {
  const s = session(),
    cfg = { target: 54, boost: 10, cooling: 0.56 };
  const run = (time: number, set: number, readback: number, bathTime = time) =>
    update(
      s,
      cfg,
      {
        time,
        bath: 60,
        t: [40, 39, 38, 37, 36, 35, 59, 60],
        readback,
        bathTime,
      },
      "Ride down",
      set,
      35,
      undefined,
      "planner",
    );
  expect(run(0, 59, 60).issue).toBe("");
  expect(run(35, 59, 60).issue).toBe("");
  expect(run(45, 58.8, 59).issue).toBe("");
  expect(run(55, 58.8, 58.8).issue).toBe("");
  expect(run(65, 58.8, 58.8, 56).issue).toBe("");
  expect(run(75, 58.8, 58.8).issue).toContain("lagging");
});
it("gathers a warm fit before the first descent decision without issuing a false lag alarm", () => {
  const s = session(),
    cfg = { target: 54, boost: 10, cooling: 0.56 };
  for (const time of [0, 10, 20, 30]) {
    const cold = 60 - 28 * Math.exp(-time / 330);
    const r = update(
      s,
      cfg,
      { time, bath: 60, readback: 60, t: [52, 46, 42, 40, 39, cold, 58, 59] },
      "Boost",
      59,
      cold,
      undefined,
      "planner",
    );
    if (time < 30) expect(r.issue).toBe("");
    else {
      expect(r.issue).toContain("Projected peak");
      expect(r.phase).toBe("Hold");
      expect(r.set).toBe(cfg.target);
    }
  }
  expect(s.fit?.source).toBe("warm");
  expect(s.fit?.good).toBe(true);
  expect(s.fit?.tau).toBeCloseTo(330, 0);
});
it("fits a nonuniform first frame from core history and rejects a cooling excursion", () => {
  const history: Reading[] = [];
  for (let time = 0; time <= 180; time += 30) {
    const cold = 60 - 28 * Math.exp(-time / 330);
    history.push({
      time,
      bath: 60,
      meatCount: 6,
      t: [
        (60 + cold) / 2,
        cold + 4,
        cold + 3,
        cold + 2,
        cold + 1,
        cold,
        25,
        20,
      ],
    });
  }
  expect(estimate(history.slice(0, 2)).good).toBe(false);
  const fit = estimate(history);
  expect(fit.source).toBe("warm");
  expect(fit.good).toBe(true);
  expect(fit.tau).toBeCloseTo(330, 0);
  expect(fit.rmse).toBeLessThan(0.01);
  expect(fit.center).toBe(history[6].t[5]);
  expect(
    estimate([
      ...history,
      { ...history[6], time: 210, t: [28, 36, 37, 38, 39, 40, 24, 20] },
    ]).good,
  ).toBe(false);
});

it("keeps a warm fit on the same sensor when a tip cools in air", () => {
  const rows: Reading[] = [0, 10, 20, 30, 60].map((time) => {
    const c = 60 - 28 * Math.exp(-time / 340);
    return {
      time,
      bath: 60,
      locked: 4,
      meatCount: 6,
      t: [time >= 30 ? 12 : 51, 47, 44, 41, c, 40, 30, 27],
    };
  });
  const fit = estimate(rows);
  expect(fit.source).toBe("warm");
  expect(fit.good).toBe(true);
  expect(fit.center).toBe(rows[4].t[4]);
  expect(fit.offset).toBe(4);
  expect(fit.tau).toBeCloseTo(340, 0);
});

it("requires the handle and same core sensor to warm together during preheat", () => {
  const start = [7.9, 7.8, 7.7, 7.55, 8, 9.15, 11.05, 14.8];
  const rising = [11, 11, 11, 10.55, 11, 13, 25, 43.05];
  expect(earlyImmersion(start, rising, 3, 51.5)).toBe(true);
  expect(earlyImmersion(start, [...rising.slice(0, 7), 22], 3, 51.5)).toBe(
    false,
  );
  expect(earlyImmersion(start, [...start.slice(0, 7), 43], 3, 51.5)).toBe(
    false,
  );
  expect(earlyImmersion(start, rising, -1, 51.5)).toBe(false);
});

it("replans the ceiling before the water reaches it and never reboosts", () => {
  const scenario = {
    inch: 1,
    start: 6,
    litres: 10,
    loss: 310,
    boost: 10,
    load: 1,
    variant: 0,
  };
  const options = {
    initialBath: 50,
    target: 56.67,
    steak: true,
    unit: "F" as const,
  };
  const settings: number[] = [];
  let adapted = false;
  const result = simulate(scenario, "planner", {
    ...options,
    trace(t, set, bath, center, phase, state) {
      if (t === 120)
        adapted =
          phase === "Boost" &&
          state.heating * 108 > 1 &&
          bath < options.target &&
          set > options.target &&
          set < settings[0];
      settings.push(set);
    },
  });
  expect(adapted).toBe(true);
  expect(settings.every((v, i) => !i || v <= settings[i - 1])).toBe(true);
  expect(result.reason).toBe("");
  expect(result.peak).toBeLessThan(options.target + 0.5 / 1.8);
  expect(result.minutes!).toBeLessThan(
    simulate(scenario, "constant", options).minutes!,
  );
});
it("ignores reused Nano samples and ends early boost immediately at target", () => {
  const state = session(true);
  for (const time of [0, 10, 20, 30]) {
    const core = time === 30 ? 55 : 25;
    const result = update(
      state,
      { target: 55, boost: 10, cooling: 0.7 },
      { time, bathTime: 0, bath: 50, t: Array(8).fill(core), locked: 0 },
      "Boost",
      60,
      core,
      undefined,
      "planner",
    );
    if (time === 30) expect(result).toMatchObject({ phase: "Hold", set: 55 });
  }
  expect(state.bathPoints).toHaveLength(1);
});
