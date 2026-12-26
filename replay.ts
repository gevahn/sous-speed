import { readFileSync } from "node:fs";
import { estimate, type Reading } from "./src/control/Estimator";
if (!process.argv[2]) throw Error("Provide a Sous Speed session CSV path");
const [header, ...lines] = readFileSync(process.argv[2], "utf8")
  .trim()
  .split(/\r?\n/);
const cols = header.split(",");
const history: Reading[] = [];
let origin = 0;
console.log("second,centerC,tauS,rmseC,uncertaintyC,good,quarterInchC");
for (const line of lines) {
  const cells = line.split(",");
  const get = (name: string) => cells[cols.indexOf(name)];
  if (get("state") === "Preheat" || !get("bath")) continue;
  const now = Date.parse(get("time")) / 1000;
  const t = Array.from({ length: 8 }, (_, i) => get("T" + (i + 1)));
  if (!Number.isFinite(now) || !t.every((x) => x && Number.isFinite(+x)))
    continue;
  if (!origin) origin = now;
  if (history.length && now - origin - history.at(-1)!.time < 30) continue;
  history.push({ time: now - origin, bath: +get("bath"), t: t.map(Number) });
  const fit = estimate(history);
  console.log(
    [
      now - origin,
      fit.center,
      fit.tau,
      fit.rmse,
      fit.uncertainty,
      fit.good,
      fit.depth(6.35),
    ].join(","),
  );
}
if (!history.length) throw Error("No usable in-bath samples found");
