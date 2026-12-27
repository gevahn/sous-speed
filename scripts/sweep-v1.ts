import { run } from "../src/sim/slab";
import { mkdirSync, writeFileSync } from "node:fs";
const rows = [
  "inches,startC,litres,coolingFmin,boostF,offCentre,gapSeconds,minutes,baselineMinutes,peakC,baselinePeakC,bandC,baselineBandC",
];
let worst = 0,
  failed = 0,
  gain = 0;
for (const d of [1, 1.5, 2])
  for (const start of [4, 21])
    for (const l of [5, 8, 12])
      for (const rate of [0.3, 0.6, 1, 1.5]) {
        const base = run(d, start, l, rate, 0);
        for (const boost of [10, 15, 25])
          for (const [offset, gap] of [
            [0, 0],
            [1, 5],
            [0, 30],
            [1, 120],
          ]) {
            const r = run(d, start, l, rate, boost, !!offset, gap);
            worst = Math.max(worst, (r.peak - 55) * 1.8);
            if (!r.arrival || r.peak > 55 + 1 / 1.8) failed++;
            gain += base.arrival - r.arrival;
            rows.push(
              [
                d,
                start,
                l,
                rate,
                boost,
                offset,
                gap,
                r.arrival,
                base.arrival,
                r.peak,
                base.peak,
                r.band,
                base.band,
              ]
                .map((n) => +n.toFixed(3))
                .join(","),
            );
          }
      }
console.log({ worst, failed, meanMinutesSaved: gain / (rows.length - 1) });
mkdirSync("results/archive", { recursive: true });
writeFileSync("results/archive/sweep-v1.csv", rows.join("\n") + "\n");
