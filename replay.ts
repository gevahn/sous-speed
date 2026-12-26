import { readFileSync } from "node:fs";
import { coreIndex, CoreTracker } from "./src/control/core";
import {
  estimate,
  sampleInterval,
  type Reading,
} from "./src/control/Estimator";
if (!process.argv[2]) throw Error("Provide a Sous Speed session CSV path");
const [header, ...lines] = readFileSync(process.argv[2], "utf8")
  .trim()
  .split(/\r?\n/);
const cols = header.split(",");
const history: Reading[] = [];
let origin = 0;
let prior: ReturnType<typeof estimate> | undefined;
const tracker = new CoreTracker();
console.log(
  "second,centerC,tauS,rmseC,uncertaintyC,good,quarterInchC,coreSensor,source,probeStatus",
);
for (const line of lines) {
  const cells = line.split(",");
  const get = (name: string) => cells[cols.indexOf(name)];
  if (get("state") === "Preheat" || !get("bath")) continue;
  const now = Date.parse(get("time")) / 1000;
  const t = Array.from({ length: 8 }, (_, i) => get("T" + (i + 1)));
  if (!Number.isFinite(now) || !t.every((x) => x && Number.isFinite(+x)))
    continue;
  if (!origin) origin = now;
  const values = t.map(Number),
    meatCount = Number(get("meatCount") || 6),
    locked = get("lockedCoreSensor")
      ? Number(get("lockedCoreSensor")) - 1
      : undefined,
    core = coreIndex(values, meatCount, locked);
  if (
    !tracker.read(
      values[core],
      Number(get("probeMode") || 0),
      Number(get("predictionState") || 1),
      now * 1000,
    )
  )
    continue;
  if (tracker.reacquired) history.length = 0;
  if (
    history.length &&
    now - origin - history.at(-1)!.time < sampleInterval(prior, history) &&
    get("state") !== "Paused"
  )
    continue;
  history.push({
    time: now - origin,
    bath: +get("bath"),
    t: values,
    meatCount,
    locked,
  });
  const fit = estimate(history);
  prior = fit;
  console.log(
    [
      now - origin,
      fit.center,
      fit.good ? fit.tau : "",
      fit.rmse,
      fit.uncertainty,
      fit.good,
      fit.good ? fit.depth(6.35) : "",
      core + 1,
      fit.source,
      tracker.reason,
    ].join(","),
  );
}
if (!history.length) throw Error("No usable in-bath samples found");
