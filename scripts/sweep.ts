import { simulate } from "../src/sim/revision2";
import { mkdirSync, writeFileSync } from "node:fs";
const stress = process.argv.includes("--stress");
let variant = 0;
const rows = [
  "inch,start,litres,loss,boost,load,variant,method,minutes,peak,band,poorFitFallback",
];
for (const inch of [1, 1.5, 2])
  for (const start of [4, 21])
    for (const litres of [6, 10, 12])
      for (const loss of [200, 375, 450])
        for (const boost of [8, 10, 18])
          for (const load of [1, 2]) {
            const cfg = {
              inch,
              start,
              litres,
              loss,
              boost,
              load,
              variant: stress ? variant++ % 60 : 0,
            };
            for (const method of ["constant", "baseline", "planner"] as const) {
              const r = simulate(cfg, method);
              rows.push(
                [
                  ...Object.values(cfg),
                  method,
                  +r.minutes.toFixed(3),
                  +r.peak.toFixed(4),
                  +r.band.toFixed(4),
                  r.poor,
                ].join(","),
              );
            }
          }
mkdirSync("results/sweeps", { recursive: true });
writeFileSync(
  stress
    ? "results/sweeps/regression-stress.csv"
    : "results/sweeps/regression-clean.csv",
  rows.join("\n") + "\n",
);
for (const m of ["constant", "baseline", "planner"]) {
  const data = rows.map((r) => r.split(",")).filter((r) => r[7] === m);
  console.log(
    m,
    data.length,
    data.filter((r) => Number(r[9]) > 55 + 1 / 1.8).length,
    data.filter((r) => r[11] === "true").length,
    stress
      ? "stress cases only"
      : data.reduce((s, r) => s + Number(r[8]), 0) / data.length,
  );
}
