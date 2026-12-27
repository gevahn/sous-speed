import { test, expect } from "vitest";
import {
  HoldClock,
  validCheckpoint,
  duration,
  validHold,
  type Checkpoint,
  tolerance,
} from "./longCook";
import { celsius } from "../temperature";
const target = celsius(155);
function initial(): Checkpoint {
  return {
    target,
    hours: 24,
    nano: "n",
    probe: "p",
    sensor: 3,
    started: 0,
    verified: 0,
    bathReady: false,
    reached: false,
    completed: false,
    events: [],
  };
}
function sample(h: HoldClock, now: number, core = target, bath = target) {
  return h.sample({ now, bathAt: now, coreAt: now, core, bath });
}
test("a full 24 h requires 24 hours in range and holds past completion", () => {
  const h = new HoldClock(initial(), 0);
  sample(h, 0, 20, 28);
  sample(h, 300000, 35);
  sample(h, 3600000, target - tolerance);
  expect(h.data.verified).toBe(0);
  const messages = [];
  for (let i = 1; i <= 24 * 720 + 1; i++) {
    const e = sample(h, 3600000 + i * 5000);
    if (e?.alarm) messages.push(e.message);
    if (i === 24 * 720 - 1) expect(h.data.completed).toBe(false);
  }
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain("keep holding");
  expect(h.data.completed).toBe(true);
  expect(duration(h.data.verified)).toBe("24:00:05");
  expect(validCheckpoint(h.data)).toBe(true);
});
test("drift in either sensor suspends immediately and alerts once per incident", () => {
  const h = new HoldClock(initial(), 0);
  sample(h, 0);
  sample(h, 5000);
  expect(sample(h, 10000, celsius(149))?.alarm).toBe(false);
  expect(sample(h, 40000, celsius(149))?.alarm).toBe(true);
  expect(sample(h, 45000, celsius(149))).toBeUndefined();
  sample(h, 50000);
  sample(h, 55000);
  expect(h.data.verified).toBe(10000);
  expect(sample(h, 60000, target, celsius(161))?.message).toContain("Bath");
  expect(h.data.verified).toBe(10000);
});
test("stale, duplicate, sleeping and interrupted samples cannot add unobserved time", () => {
  const h = new HoldClock(initial(), 0);
  sample(h, 0);
  sample(h, 5000);
  sample(h, 5000);
  h.sample({
    now: 10000,
    coreAt: 5000,
    bathAt: 10000,
    bath: target,
    core: target,
  });
  h.sample({
    now: 20000,
    coreAt: 5000,
    bathAt: 20000,
    bath: target,
    core: target,
  });
  sample(h, 25000);
  expect(sample(h, 100000)?.alarm).toBe(true);
  expect(h.data.verified).toBe(5000);
  const resumed = new HoldClock(h.data, 900000);
  sample(resumed, 900000);
  sample(resumed, 905000);
  expect(h.data.verified).toBe(10000);
});
test("long cook rejects invalid targets, durations and recovery records", () => {
  expect(validHold(NaN, 24)).toBe(false);
  expect(validHold(target, 0)).toBe(false);
  expect(validHold(target, 24)).toBe(true);
  expect(validCheckpoint({ ...initial(), verified: -1 })).toBe(false);
  expect(validCheckpoint({ ...initial(), sensor: 7 })).toBe(false);
  expect(validCheckpoint({ ...initial(), completed: true })).toBe(false);
});
function gap(h: HoldClock, now: number, bath = target, bathAt = now) {
  return h.monitor({ now, bathAt, bath, coreAt: 0 }, true);
}
function anchor(h: HoldClock, time = 0, core = target) {
  h.model.observe({
    time,
    bath: target,
    locked: 3,
    meatCount: 5,
    t: [20, 10, 15, core, target],
  });
}
test("a mixed 24-hour goal alerts once with the actual estimated share", () => {
  const h = new HoldClock(
    { ...initial(), verified: 23 * 3600000, reached: true },
    0,
  );
  anchor(h);
  const alerts = [];
  for (let now = 0; now <= 3605000; now += 5000) {
    for (const e of gap(h, now)) if (e.alarm) alerts.push(e.message);
  }
  expect(alerts).toHaveLength(2);
  expect(alerts[0]).toContain("one minute");
  expect(alerts[1]).toContain("01:00:00 modeled");
  expect(h.data.verified).toBe(23 * 3600000);
  expect(h.data.estimated).toBe(3605000);
  expect(h.data.completed).toBe(true);
  expect(validCheckpoint(h.data)).toBe(true);
  expect(validCheckpoint({ ...h.data, estimated: -1 })).toBe(false);
  expect(validCheckpoint({ ...h.data, estimated: NaN })).toBe(false);
});
test("a simulated warmup follows the last locked sensor and excludes out-of-band and stale bath time", () => {
  const h = new HoldClock(initial(), 0);
  anchor(h, 0, 30);
  gap(h, 0);
  expect(h.estimate).toBe(30);
  gap(h, 5000);
  expect(h.estimate).toBeGreaterThan(30);
  expect(h.data.estimated).toBeUndefined();
  expect(h.data.reached).toBe(false);
  for (let now = 10000; now <= 14400000; now += 5000) gap(h, now);
  expect(h.data.estimated).toBeGreaterThan(0);
  const before = h.data.estimated;
  gap(h, 14405000, celsius(149));
  expect(
    gap(h, 14435000, celsius(149)).some(
      (e) => e.alarm && e.message.includes("Bath"),
    ),
  ).toBe(true);
  gap(h, 14455000, target, 14435000);
  expect(h.data.estimated).toBe(before);
  expect(h.data.verified).toBe(0);
  expect(h.estimate).toBeUndefined();
});
test("model fits warming readings, flags a disagreement and never double counts a handoff", () => {
  const h = new HoldClock(initial(), 0);
  for (let s = 0; s <= 120; s += 15)
    anchor(h, s, target - 25 * Math.exp(-s / 1800));
  expect(h.model.fitted).toBe(true);
  expect(h.model.tau).toBeCloseTo(1800, 1);
  gap(h, 125000);
  expect(h.estimate).toBeCloseTo(target - 25 * Math.exp(-125 / 1800), 3);
  const live = (now: number) =>
    h.monitor(
      { now, bathAt: now, coreAt: now, bath: target, core: target },
      false,
    );
  expect(
    live(130000).some((e) => e.alarm && e.message.includes("differs")),
  ).toBe(true);
  expect(h.estimate).toBeUndefined();
  live(135000);
  expect(h.data.verified).toBe(5000);
  expect(h.data.estimated).toBeUndefined();
});

test("both range endpoints count, cooling escalates and recovery preserves time", () => {
  const h = new HoldClock(initial(), 0);
  expect(sample(h, 0, celsius(80), celsius(155))).toBeUndefined();
  sample(h, 5000, celsius(150), celsius(160));
  sample(h, 10000, celsius(160), celsius(150));
  expect(h.data.verified).toBe(5000);
  expect(sample(h, 15000, celsius(140))?.alarm).toBe(false);
  expect(sample(h, 45000, celsius(140))?.message).toContain("floating bag");
  expect(sample(h, 46000, celsius(139))?.alarm).toBe(true);
  expect(sample(h, 47000, celsius(139))).toBeUndefined();
  expect(sample(h, 48000, celsius(161))?.alarm).toBe(true);
  sample(h, 49000);
  sample(h, 54000);
  expect(h.data.verified).toBe(10000);
});
test("a cold core during warmup doesn't mask a bath failure", () => {
  const h = new HoldClock(initial(), 0);
  sample(h, 0, 20);
  expect(sample(h, 5000, 21, celsius(139))?.message).toContain("water level");
});
