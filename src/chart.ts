import { fahrenheit } from "./protocol/nano";
const canvas = document.querySelector("canvas")!,
  ctx = canvas.getContext("2d")!;
const range = document.querySelector("select")!;
type Point = [number, ...(number | undefined)[]];
const points: Point[] = [];
let forecast: Point[] = [];
export function trajectory(path: number[]) {
  const now = Date.now();
  forecast = path.map((v, i) => [
    now + 30000 * i,
    undefined,
    undefined,
    undefined,
    v,
  ]);
}
export function plot(f: boolean, ...data: (number | undefined)[]) {
  const now = Date.now(),
    minutes = +range.value,
    span = minutes * 60000;
  if (data.length) points.push([now, ...data]);
  while (points.length && points[0][0] < now - 3600000) points.shift();
  const rows = points.filter((p) => now - p[0] <= span).concat(forecast);
  const future = Math.max(0, (forecast.at(-1)?.[0] ?? now) - now);
  const unit = (v: number) => (f ? fahrenheit(v) : v);
  const values = rows.flatMap((p) =>
    p
      .slice(1)
      .filter((n): n is number => n !== undefined)
      .map(unit),
  );
  document.getElementById("empty")!.hidden = !!values.length;
  const min = values.length
    ? Math.floor((Math.min(...values) - 3) / 5) * 5
    : f
      ? 40
      : 10;
  const step =
    Math.ceil(
      ((values.length ? Math.max(...values) + 3 : f ? 160 : 70) - min) / 20,
    ) * 5;
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    d = devicePixelRatio;
  canvas.width = w * d;
  canvas.height = h * d;
  ctx.scale(d, d);
  ctx.fillStyle = "#777b76";
  ctx.font = "12px Arial";
  for (let i = 0; i <= 4; i++) {
    const y = 10 + ((h - 38) * i) / 4;
    ctx.fillText(String(min + (4 - i) * step) + "°", 0, y + 4);
    ctx.strokeStyle = "#e8e8e2";
    ctx.beginPath();
    ctx.moveTo(38, y);
    ctx.lineTo(w, y);
    ctx.stroke();
    ctx.fillText(
      future
        ? Math.round((((span + future) * i) / 4 - span) / 60000) + "m"
        : i === 4
          ? "Now"
          : "−" + (minutes * (4 - i)) / 4 + "m",
      24 + (i * (w - 50)) / 4,
      h - 2,
    );
  }
  ["#dc4524", "#267eac", "#85867f", "#40865b"].forEach((color, j) => {
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash(j >= 2 ? [6, 4] : []);
    ctx.beginPath();
    let last = 0;
    for (const p of rows) {
      const v = p[j + 1];
      if (v === undefined) {
        last = 0;
        continue;
      }
      const x = w - 4 - ((now + future - p[0]) / (span + future)) * (w - 42),
        y = 10 + (1 - (unit(v) - min) / (4 * step)) * (h - 38);
      if (p[0] - last > (j === 3 ? 45000 : 7500)) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      if (p === rows.at(-1)) ctx.fillRect(x - 2, y - 2, 4, 4);
      last = p[0];
    }
    ctx.stroke();
  });
}
