import { simulate, type Options } from "../src/sim/revision2";
import { celsius, fahrenheit } from "../src/protocol/nano";
import { writeFileSync, mkdirSync } from "node:fs";
const folder = "results/steak";
mkdirSync(folder, { recursive: true });
const columns =
  "case,method,lossW,capDeltaF,unit,angle,offset,alpha,noiseC,bias,seed,heaterMode,gapS,predictionBiasC,lossScale,firstDescentMin,holdMin,at129Min,at130Min,peakF,quarterInchPeakF,maxFitErrorF,fallback,goal";
const performance = [columns],
  faults = [columns],
  sensitivity = [columns],
  trace = ["minute,setF,bathF,centerF,estimatedF,phase,fitGood"];
function run(
  rows: string[],
  name: string,
  loss = 375,
  boost = 12,
  options: Options = {},
  method: "constant" | "baseline" | "planner" = "planner",
) {
  const opts = {
    steak: true,
    target: celsius(130),
    hint: 38.1,
    unit: "C" as const,
    probeBias: 0,
    noise: 0.035,
    bias: 0.003,
    seed: 0,
    angle: 30,
    offset: 1,
    mode: 0,
    gap: 0,
    alpha: 1.3e-7,
    lossScale: 1,
    ...options,
  };
  const r = simulate(
    {
      inch: 1.5,
      start: celsius(40),
      litres: 10,
      loss,
      boost,
      load: 1,
      variant: 0,
    },
    method,
    opts,
  );
  const goal =
    r.exact !== null &&
    r.exact >= 45 &&
    r.exact <= 60 &&
    fahrenheit(r.peak) < 131 &&
    !r.reason;
  rows.push(
    [
      name,
      method,
      loss,
      boost,
      opts.unit,
      opts.angle,
      opts.offset,
      opts.alpha,
      opts.noise,
      opts.bias,
      opts.seed,
      opts.mode,
      opts.gap,
      opts.probeBias,
      opts.lossScale,
      ...[
        r.ride < 0 ? null : r.ride,
        r.held < 0 ? null : r.held,
        r.minutes || null,
        r.exact,
        fahrenheit(r.peak),
        fahrenheit(r.band),
        r.maxError * 1.8,
      ].map((v) => v?.toFixed(3)),
      r.reason,
      goal,
    ].join(","),
  );
}
if (!process.argv.includes("--faults")) {
  for (const m of ["constant", "baseline", "planner"] as const)
    run(
      performance,
      "reference",
      375,
      12,
      {
        trace:
          m === "planner"
            ? (t, set, bath, core, phase, state) => {
                trace.push(
                  [
                    t / 60,
                    ...[
                      set,
                      bath,
                      core,
                      phase === "Hold" ? undefined : state.fit?.center,
                    ].map((x) =>
                      x === undefined ? "" : fahrenheit(x).toFixed(3),
                    ),
                    phase,
                    phase === "Hold" ? undefined : state.fit?.good,
                  ].join(","),
                );
              }
            : undefined,
      },
      m,
    );
  for (const unit of ["C", "F"] as const)
    for (const angle of [25, 30, 35])
      for (const offset of [0.75, 1, 1.25])
        for (const seed of [1, 2, 3])
          run(performance, "replicate", 375, 12, {
            unit,
            angle,
            offset,
            seed,
            noise: 0.05,
            bias: 0.005,
          });
  for (const loss of [325, 375, 425])
    for (const boost of [10, 11, 12, 14])
      for (const unit of ["C", "F"] as const)
        run(sensitivity, "fan-cap", loss, boost, { unit });
  for (const alpha of [1.1e-7, 1.2e-7, 1.4e-7, 1.5e-7])
    run(sensitivity, "diffusivity", 375, 12, { alpha });
  for (const [name, lines] of Object.entries({
    performance,
    sensitivity,
    trace,
  }))
    writeFileSync(folder + "/" + name + ".csv", lines.join("\n") + "\n");
  console.log(performance.slice(1, 4));
  const reps = performance.slice(4).map((r) => r.split(","));
  console.log(
    "replicates",
    reps.length,
    "goal",
    reps.filter((r) => r.at(-1) === "true").length,
    "fallback",
    reps.filter((r) => r[22]).length,
  );
} else {
  for (const gap of [5, 30, 120]) run(faults, "gap", 375, 12, { gap });
  for (const mode of [1, 2]) run(faults, "heater", 375, 12, { mode });
  for (const probeBias of [-2, 2])
    run(faults, "probe disagreement", 375, 12, { probeBias });
  for (const offset of [-0.7, -1.5])
    run(faults, "short tip", 375, 12, { offset });
  for (const angle of [10, 16, 50]) run(faults, "angle", 375, 12, { angle });
  for (const lossScale of [0.5, 0.75])
    run(faults, "weaker cooling", 375, 12, { lossScale });
  run(faults, "heat conduction", 375, 12, { bias: 0.03 });
  writeFileSync(folder + "/faults.csv", faults.join("\n") + "\n");
  console.log(faults.length - 1, "fault cases");
}
