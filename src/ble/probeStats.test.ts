import { expect, test } from "vitest";
import { advertisement, ProbeStats } from "./probeStats";
function frame() {
  const b = new DataView(new ArrayBuffer(38), 7, 23);
  b.setUint8(0, 1);
  let packed = 0n;
  for (let i = 7; i >= 0; i--) packed = packed * 8192n + BigInt(800 + i * 20);
  for (let i = 5; i < 18; i++) {
    b.setUint8(i, Number(packed & 255n));
    packed >>= 8n;
  }
  return b;
}
test("decode manufacturer view without company id at a byte offset; reject relays", () => {
  const b = frame();
  expect(advertisement(b)?.t).toEqual([20, 21, 22, 23, 24, 25, 26, 27]);
  b.setUint8(18, 1);
  expect(advertisement(b)?.t).toEqual([20]);
  b.setUint8(0, 2);
  expect(advertisement(b)).toBeUndefined();
  expect(advertisement(new DataView(new ArrayBuffer(10)))).toBeUndefined();
});
test("identical temperatures are independent of GATT sequence advancement and packet arrival", () => {
  const s = new ProbeStats(0, false);
  const b = frame();
  s.broadcast(300, b, -80);
  s.broadcast(400, b, -60);
  s.broadcast(500);
  s.read(8001, 8000, "timeout");
  s.link(9000, true);
  s.link(10000, false);
  s.link(12000, true);
  const bytes = new Uint8Array(30);
  for (const n of [23, 23, 24, 1]) {
    bytes[4] = n;
    s.read(13000, 52, bytes);
  }
  expect([
    s.seen,
    s.adv.count,
    s.direct.count,
    s.advances,
    s.repeats,
    s.resets,
  ]).toEqual([3, 2, 4, 1, 1, 1]);
  expect(s.stats(14000).link).toContain("11.0 s without GATT ready");
  expect(s.stats(14000).adv).toContain("-70 dBm avg");
  expect(s.timeoutsWithAds).toBe(1);
  expect(s.disconnects).toBe(1);
});

test("counts full sequences separately when tip-only packets interleave", () => {
  const stats = new ProbeStats(0, true);
  const frame = new Uint8Array(30);
  for (const [ms, seq, mode] of [
    [500, 1, 0],
    [1000, 1, 1],
    [1500, 1, 0],
    [7000, 2, 1],
    [12000, 3, 0],
  ]) {
    frame[4] = seq;
    frame[21] = mode;
    stats.read(ms, 10, frame);
  }
  expect(stats.stats(13000).direct.join(" ")).toContain(
    "2 distinct full samples · longest gap 11.5 s",
  );
});

test("diagnostic summary distinguishes setup failure from stalled status reads", () => {
  const s = new ProbeStats(0, false);
  s.stage(0, "Open connection");
  s.stage(100, "Find service");
  s.stage(600, "Read first temperature");
  s.broadcast(1200, frame(), -52);
  s.read(8600, 8000, "timeout");
  s.stage(8600, "Failed");
  expect(s.steps).toEqual([
    "Open connection 0.1 s",
    "Find service 0.5 s",
    "Read first temperature 8.0 s failed",
  ]);
  expect(s.advice(9000)).toContain("still broadcasting");
});
