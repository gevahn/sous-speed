import { expect, it } from "vitest";
import {
  HoldClock,
  totalTime,
  validCheckpoint,
  type Checkpoint,
} from "./longCook";
import {
  appendHistory,
  comparison,
  historyCsv,
  historyStats,
  pendingSamples,
  trackHistory,
  validHistory,
} from "./probeHistory";
function status(high: number, low = 0, session = 42) {
  const b = new Uint8Array(100),
    v = new DataView(b.buffer);
  v.setUint32(0, low, true);
  v.setUint32(4, high, true);
  v.setUint32(94, session, true);
  v.setUint16(98, 5000, true);
  // T2 at 68°C, 13-bit packed with a 20°C offset.
  v.setUint32(8, 1760 << 13, true);
  return b;
}
function cook(): Checkpoint {
  return {
    target: 68,
    hours: 24,
    nano: "n",
    probe: "p",
    sensor: 1,
    started: 1,
    verified: 12000,
    bathReady: true,
    reached: true,
    completed: false,
    events: [],
  };
}
const sample = (seq: number, t = 68) => ({
  seq,
  t: [40, t, 40, 40, 40, 40, 40, 40],
});
it("recovers only missed sequences across reload without crediting time", () => {
  const c = cook();
  trackHistory(c, status(10), 100000);
  const h = trackHistory(c, status(14), 120000)!;
  expect(pendingSamples(h)).toBe(3);
  expect(() => appendHistory(h, [sample(11), sample(13)], c)).toThrow();
  expect(h.samples).toHaveLength(0);
  appendHistory(h, [sample(11)], c);
  const restored = structuredClone(c);
  expect(validHistory(restored.history!)).toBe(true);
  const next = trackHistory(restored, status(14), 121000)!;
  appendHistory(next, [sample(12, 67), sample(13)], restored);
  expect(next.samples.map((x) => x.at)).toEqual([105000, 110000, 115000]);
  expect(historyStats(restored)).toEqual({ min: 67, max: 68, outside: 0 });
  expect(pendingSamples(next)).toBe(0);
  expect(restored.verified).toBe(12000);
  expect(
    historyCsv(restored)
      .split("\n")
      .slice(1)
      .every((x) => x.endsWith(",,0,probe log,0")),
  ).toBe(true);
});
it("skips overwritten records and stops on a different log session", () => {
  const c = cook();
  trackHistory(c, status(10).slice(0, 90), 100000);
  expect(c.history).toBeUndefined();
  trackHistory(c, status(10), 100000);
  const h = trackHistory(c, status(14, 13), 120000)!;
  expect(h.missing).toBe(2);
  expect(h.pending).toEqual([{ first: 13, last: 13, at: 115000 }]);
  expect(trackHistory(c, status(15, 0, 43), 125000)).toBeUndefined();
  expect(h.warning).toMatch(/session changed/);
  expect(
    validHistory({ ...h, pending: [{ first: 1, last: 15, at: 10 }] }),
  ).toBe(false);
});

function outage(start = 68) {
  const c = cook();
  trackHistory(c, status(10), 100000);
  const clock = new HoldClock(c, 100000);
  clock.model.observe({
    time: 100,
    bath: 68,
    t: sample(10, start).t,
    locked: 1,
  });
  for (let now = 105000; now <= 125000; now += 5000) {
    clock.monitor({ now, bathAt: now, bath: 68, coreAt: 100000 }, true);
    clock.monitor(
      { now: now + 1000, bathAt: now, bath: 68, coreAt: 100000 },
      true,
    );
  }
  return c;
}
it("moves each modeled millisecond once, across batch boundaries and checkpoint restoration", () => {
  const c = outage();
  const h = trackHistory(c, status(16), 130000)!;
  expect(c.estimated).toBe(20000);
  expect(h.trace).toHaveLength(4);
  appendHistory(h, [sample(11), sample(12)], c);
  expect(c.estimated).toBe(15000);
  expect(c.verified).toBe(17000);
  const next: Checkpoint = JSON.parse(JSON.stringify(c));
  expect(validHistory(next.history!)).toBe(true);
  appendHistory(next.history!, [sample(13), sample(14), sample(15)], next);
  expect(next.verified).toBe(32000);
  expect(next.estimated).toBe(0);
  expect(comparison(next)).toMatchObject({
    n: 5,
    mean: 0,
    worst: 0,
    replaced: 20000,
    credited: 20000,
  });
  expect(next.history!.trace).toHaveLength(0);
  expect(() => appendHistory(next.history!, [sample(15)], next)).toThrow();
  expect(totalTime(next)).toBe(32000);
  expect(historyCsv(next)).toContain("model_minus_measured_C");
});
it("removes false estimates around a measured excursion and reopens a completed goal", () => {
  const c = outage();
  c.hours = 0.25;
  c.verified = 880000;
  c.completed = true;
  const h = trackHistory(c, status(16), 130000)!;
  appendHistory(
    h,
    [sample(11), sample(12), sample(13, 64), sample(14), sample(15)],
    c,
  );
  expect(c.completed).toBe(false);
  expect(c.verified).toBe(890000);
  expect(c.estimated).toBe(0);
  expect(comparison(c)).toMatchObject({
    n: 5,
    mean: 0.8,
    worst: 4,
    bias: 0.8,
    credited: 10000,
    replaced: 20000,
  });
  expect(validCheckpoint(c)).toBe(true);
});
it("can credit previously missed warmup time and close the goal while keeping a bath excursion excluded", () => {
  const c = outage(60);
  c.hours = 0.25;
  c.verified = 890000;
  const h = trackHistory(c, status(16), 130000)!;
  h.trace![0][2] = 64;
  appendHistory(
    h,
    [11, 12, 13, 14, 15].map((i) => sample(i)),
    c,
  );
  expect(c.completed).toBe(true);
  expect(totalTime(c)).toBe(905000);
  expect(comparison(c).bias).toBeLessThan(-7);
  expect(validCheckpoint(c)).toBe(true);
});
it("intersects offset polls with only the retained records and interpolates the original prediction", () => {
  const c = outage();
  const h = trackHistory(c, status(16, 13), 131000)!;
  h.trace![2][4] = 66;
  appendHistory(h, [sample(13), sample(14), sample(15)], c);
  expect(h.samples[0].model).toBeCloseTo(66.4);
  expect(comparison(c).credited).toBe(9000);
  expect(c.estimated).toBe(11000);
  expect(totalTime(c)).toBe(32000);
});
it("leaves estimates alone on clock mismatch, invalid temperatures or missing Nano coverage", () => {
  const c = outage();
  const h = trackHistory(c, status(16), 190000)!;
  appendHistory(
    h,
    [11, 12, 13, 14, 15].map((i) => sample(i)),
    c,
  );
  expect(comparison(c).n).toBe(0);
  expect(c.estimated).toBe(20000);
  const d = outage(),
    hd = trackHistory(d, status(16), 130000)!;
  hd.trace!.pop();
  appendHistory(
    hd,
    [sample(11), sample(12, 300), sample(13), sample(14), sample(15)],
    d,
  );
  expect(d.estimated).toBe(15000);
  expect(d.verified).toBe(17000);
});

it("credits only aligned in-range probe-only intervals in the screen-off window across batches", () => {
  const c = cook();
  c.hours = 0.25;
  c.verified = 891000;
  c.sleepWindows = [[102000, 119000]];
  trackHistory(c, status(10), 100000);
  const h = trackHistory(c, status(15), 125000)!;
  appendHistory(h, [sample(11), sample(12)], c);
  expect(c.probeOnly).toBe(8000);
  const restored = structuredClone(c);
  appendHistory(restored.history!, [sample(13), sample(14, 55)], restored);
  expect(restored.probeOnly).toBe(13000);
  expect(restored.completed).toBe(true);
  expect(restored.verified).toBe(891000);
  expect(restored.estimated).toBeUndefined();
  expect(validCheckpoint(restored)).toBe(true);
  expect(validCheckpoint({ ...restored, probeOnly: -1 })).toBe(false);
  expect(
    validCheckpoint({
      ...restored,
      sleepWindows: [
        [102000, 119000],
        [110000, 120000],
      ],
    }),
  ).toBe(false);
});
it("excludes unaligned or overwritten screen-off time", () => {
  const c = cook();
  c.sleepWindows = [[100000, 200000]];
  trackHistory(c, status(10), 100000);
  const h = trackHistory(c, status(14, 13), 120000)!;
  appendHistory(h, [sample(13)], c);
  expect(c.probeOnly).toBe(5000);
  trackHistory(c, status(16), 190000);
  appendHistory(h, [sample(15)], c);
  expect(c.probeOnly).toBe(5000);
});
