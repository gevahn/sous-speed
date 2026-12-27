import { expect, it } from "vitest";
import type { Checkpoint } from "./longCook";
import {
  appendHistory,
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
  expect(() => appendHistory(h, [sample(11), sample(13)])).toThrow();
  expect(h.samples).toHaveLength(0);
  appendHistory(h, [sample(11)]);
  const restored = structuredClone(c);
  expect(validHistory(restored.history!)).toBe(true);
  const next = trackHistory(restored, status(14), 121000)!;
  appendHistory(next, [sample(12, 67), sample(13)]);
  expect(next.samples.map((x) => x.at)).toEqual([105000, 110000, 115000]);
  expect(historyStats(restored)).toEqual({ min: 67, max: 68, outside: 1 });
  expect(pendingSamples(next)).toBe(0);
  expect(restored.verified).toBe(12000);
  expect(
    historyCsv(restored)
      .split("\n")
      .slice(1)
      .every((x) => x.endsWith(",,0,probe log")),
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
