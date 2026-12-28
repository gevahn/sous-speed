import { it, expect } from "vitest";
import { loadRows, storeRows } from "./logStorage";
it("stores a full day of five-second readings in under 1.4 million characters and preserves incremental credits", () => {
  const rows = Array.from({ length: 17280 }, (_, i) => ({
    seq: 200 + i,
    at: 1798000000000 + i * 5000,
    t: Array.from({ length: 8 }, (_, j) => (1760 + j) / 20 - 20),
    model: 68.123456789,
    bath: 68.3,
    credited: i % 2 ? 5000 : 0,
    replaced: 5000,
    probeOnly: i % 2 ? undefined : 50,
  }));
  const raw = JSON.stringify(storeRows(rows));
  expect(raw.length).toBeLessThan(1400000);
  const restored = loadRows(JSON.parse(raw).blocksV1);
  expect(restored).toHaveLength(rows.length);
  expect(restored[0]).toEqual(rows[0]);
  expect(restored.at(-1)).toEqual(rows.at(-1));
  rows.push({ ...rows[0], seq: 20000 });
  expect(
    loadRows(JSON.parse(JSON.stringify(storeRows(rows))).blocksV1).at(-1),
  ).toEqual(rows.at(-1));
});
