import { readFileSync } from "node:fs";
import { curve } from "../src/control/cooling";
import { slope, type Point } from "../src/control/Controller";
import { fahrenheit } from "../src/temperature";

if (!process.argv[2]) throw Error("Provide a 10 L pot calibration CSV path");
const [head, ...lines] = readFileSync(process.argv[2], "utf8")
  .trim()
  .split(/\r?\n/);
const header = head.replace(/^\uFEFF/, "").split(",");
const points: Point[] = [];
let cut = -1;
for (const line of lines) {
  const fields = line.split(",");
  const get = (name: string) => fields[header.indexOf(name)]?.trim();
  if (get("controlMode") && get("controlMode") !== "Calibration")
    throw Error("Expected a pot calibration, not a cook");
  const t = Date.parse(get("time")) / 1000;
  if (
    !get("bath") ||
    !Number.isFinite(+get("bath")) ||
    !Number.isFinite(t) ||
    t < (points.at(-1)?.[0] ?? 0)
  )
    throw Error("Expected ordered session log with time and bath in °C");
  if (
    cut < 0 &&
    get("state") === "Hold" &&
    +get("sent") > 0 &&
    +get("sent") < +get("bath")
  )
    cut = points.length;
  points.push([t, +get("bath")]);
}
if (cut < 8 || points.length - cut < 30)
  throw Error("Expected pot calibration with a recorded setpoint drop");
const down = points.slice(cut);
const controller = curve(down);
const heat = points.slice(0, cut).filter(([t]) => t - points[0][0] >= 30);
// Skip the initial coast. Integrate the temperature-dependent loss over each observed interval.
// drop / elapsed = rate at 130 + gradient * time-weighted mean excess above 130.
const cool = down.filter(([t]) => t - down[0][0] >= 30);
if (cool.length < 20 || heat.length < 3)
  throw Error("Need more steady heating and cooling samples");
let area = 0;
const stats: Point[] = [];
for (let i = 1; i < cool.length; i++) {
  const [t, b] = cool[i],
    [prev, a] = cool[i - 1];
  area += (fahrenheit((a + b) / 2) - 130) * (t - prev);
  const elapsed = t - cool[0][0];
  if (elapsed >= 180)
    stats.push([area / elapsed, ((cool[0][1] - b) * 108) / elapsed]);
}
const gradient = slope(stats);
const rate =
  stats.reduce((s, [x, y]) => s + y - gradient * x, 0) / stats.length;
const watts =
  ((108 * slope(heat) +
    rate +
    gradient *
      (fahrenheit(heat.reduce((s, p) => s + p[1], 0) / heat.length) - 130)) *
    41840) /
  108;
if (!(rate > 0 && gradient >= 0 && watts > 0 && stats.length > 10))
  throw Error("Invalid calibration");
function replay(legacy: boolean) {
  let temp = fahrenheit(cool[0][1]);
  let error = 0,
    max = 0;
  for (let i = 1; i < cool.length; i++) {
    const dt = (cool[i][0] - cool[i - 1][0]) / 60;
    const loss = legacy
      ? (375 * (1 + 0.04 * ((temp - 32) / 1.8 - 60)) * 108) / 41840
      : rate + gradient * (temp - 130);
    temp -= dt * loss;
    const delta = Math.abs(temp - fahrenheit(cool[i][1]));
    error += delta ** 2;
    max = Math.max(max, delta);
  }
  return {
    rmseF: Math.sqrt(error / (cool.length - 1)),
    maxF: max,
    finalF: temp,
  };
}
console.log({
  samples: points.length,
  controller,
  plant: { rate, gradient, watts },
  previous: replay(true),
  fitted: replay(false),
});
