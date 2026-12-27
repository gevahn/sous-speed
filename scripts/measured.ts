import { steakRun, type Strategy } from "../src/sim/steakRun";
import type { Options } from "../src/sim/revision2";
import { measuredBath } from "../src/sim/measuredBath";
import { fahrenheit as F } from "../src/temperature";
import { writeFileSync, mkdirSync } from "node:fs";
const lines = [
  "group,strategy,angle,offset,seed,alpha,lossScale,watts,capF,descentMin,holdMin,at129Min,at130Min,peakF,quarterInchPeakF,warning,goal",
];
function run(group: string, strategy: Strategy, opts: Options = {}) {
  const r = steakRun(strategy, opts);
  lines.push(
    [
      group,
      strategy,
      opts.angle ?? 30,
      opts.offset ?? 1,
      opts.seed ?? 0,
      opts.alpha ?? 1.3e-7,
      opts.lossScale ?? 1,
      opts.measuredBath?.effectiveWatts ?? measuredBath.effectiveWatts,
      ...[
        F(r.trace[0][3]),
        r.ride < 0 ? null : r.ride,
        r.held,
        r.minutes || null,
        r.exact,
        F(r.peak),
        F(r.band),
      ].map((x) => x?.toFixed(3)),
      r.reason,
      r.goal,
    ].join(","),
  );
  return r;
}
run("reference", "constant");
for (const strategy of ["current", "candidate"] as const) {
  run("reference", strategy);
  const reps = [];
  for (const angle of [25, 30, 35])
    for (const offset of [0.75, 1, 1.25])
      for (const seed of [1, 2, 3])
        reps.push(
          run("replicate", strategy, {
            angle,
            offset,
            seed,
            noise: 0.05,
            bias: 0.005,
          }),
        );
  console.log(
    strategy,
    reps.filter((r) => r.goal).length,
    "of",
    reps.length,
    "max peak",
    F(Math.max(...reps.map((r) => r.peak))),
    "warnings",
    reps.filter((r) => r.reason).length,
  );
  for (const alpha of [1.1e-7, 1.2e-7, 1.4e-7, 1.5e-7])
    run("diffusivity", strategy, { alpha });
  run("power", strategy, {
    measuredBath: { ...measuredBath, effectiveWatts: 750 },
  });
  for (const lossScale of [0.5, 0.75, 0.9, 1.1])
    run("cooling", strategy, { lossScale });
}
mkdirSync("results/steak", { recursive: true });
writeFileSync("results/steak/measured.csv", lines.join("\n") + "\n");
