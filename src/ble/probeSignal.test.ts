import { test, expect, vi } from "vitest";
import { ProbeSignal } from "./probeSignal";
test("weak and recovered signal each require sustained evidence", () => {
  const change = vi.fn(),
    s = new ProbeSignal(change);
  for (const [i, db] of [-85, -65, -81, -82, -83].entries())
    s.receive(i * 1000, db);
  expect(change).not.toHaveBeenCalled();
  s.receive(5000, -80);
  for (const [i, db] of [-84, -78, -76, -74, -76, -71, -72].entries())
    s.receive(6000 + i * 1000, db);
  expect(change.mock.calls).toEqual([[true, -80]]);
  s.receive(14000, -72);
  expect(change.mock.calls).toEqual([
    [true, -80],
    [false, -72],
  ]);
});
test("missing, invalid and stale RSSI never cause an alert", () => {
  const change = vi.fn(),
    s = new ProbeSignal(change);
  s.receive(0, -90);
  s.receive(2000, -85);
  for (const db of [undefined, 127, -128, NaN, 0]) s.receive(4000, db);
  s.receive(20000, -90);
  expect(change).not.toHaveBeenCalled();
  s.receive(22000, -91);
  s.receive(24000, -88);
  s.expire(39000);
  expect(change.mock.calls).toEqual([[true, -88], [false]]);
});
