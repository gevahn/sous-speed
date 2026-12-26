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
  expect(sample(h, 10000, target - 0.6)?.alarm).toBe(false);
  expect(sample(h, 40000, target - 0.6)?.alarm).toBe(true);
  expect(sample(h, 45000, target - 0.6)).toBeUndefined();
  sample(h, 50000);
  sample(h, 55000);
  expect(h.data.verified).toBe(10000);
  sample(h, 60000, target, target + 1);
  expect(sample(h, 90000, target, target + 1)?.message).toContain("Bath");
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
