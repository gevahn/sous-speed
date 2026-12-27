import { temperature } from "../temperature";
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
  const canvas = document.querySelector<HTMLCanvasElement>(".chart canvas")!;
  const range = document.querySelector<HTMLSelectElement>("#range")!;
  const now = Date.now(),
    minutes = +range.value,
    span = minutes * 60000;
  if (data.length) points.push([now, ...data]);
  while (points.length && points[0][0] < now - 3600000) points.shift();
  if (!canvas.clientWidth) return;
  const rows = points.filter((p) => now - p[0] <= span).concat(forecast);
  const future = Math.max(0, (forecast.at(-1)?.[0] ?? now) - now);
  draw(canvas, rows, f, now, span, future);
}

export function sessionPoints(lines: string[], includeCore: boolean): Point[] {
  const header = lines[0]?.split(",") ?? [];
  const [time, bath, core, readback] = [
    "time",
    "bath",
    "coreSensor",
    "readback",
  ].map((k) => header.indexOf(k));
  const rows: Point[] = [];
  for (const line of lines.slice(1)) {
    const fields = line.split(",");
    const at = Date.parse(fields[time]);
    if (!Number.isFinite(at)) continue;
    const number = (i: number) =>
      fields[i]?.trim() && Number.isFinite(+fields[i]) ? +fields[i] : undefined;
    const sensor = includeCore ? number(core) : undefined;
    rows.push([
      at,
      number(bath),
      sensor && sensor >= 1 && sensor <= 8
        ? number(header.indexOf("T" + sensor))
        : undefined,
      number(readback),
    ]);
  }
  return rows.sort((a, b) => a[0] - b[0]);
}

export function plotSession(
  target: HTMLCanvasElement,
  rows: Point[],
  f: boolean,
  gap = 7500,
  zoom = false,
) {
  if (!rows.length) return;
  const start = rows[0][0],
    span = Math.max(1000, rows[rows.length - 1][0] - start);
  draw(target, rows, f, start + span, span, 0, true, gap, zoom);
}

function draw(
  canvas: HTMLCanvasElement,
  rows: Point[],
  f: boolean,
  now: number,
  span: number,
  future: number,
  history = false,
  gap = 7500,
  zoom = false,
) {
  const ctx = canvas.getContext("2d")!;
  const minutes = span / 60000;
  const unit = temperature(f ? "F" : "C").fromC;
  let low = Infinity,
    high = -Infinity;
  for (const p of rows) {
    for (let i = 1; i < p.length; i++) {
      const v = p[i];
      if (v === undefined || !Number.isFinite(v)) continue;
      low = Math.min(low, unit(v));
      high = Math.max(high, unit(v));
    }
  }
  const populated = low !== Infinity;
  if (!history) document.getElementById("empty")!.hidden = populated;
  // Model errors near equilibrium can be much smaller than a degree.
  const close = zoom && populated && high - low < 12;
  const min = close
    ? Math.floor((low - 0.25) * 2) / 2
    : populated
      ? Math.floor((low - 3) / 5) * 5
      : f
        ? 40
        : 10;
  const step = close
    ? Math.ceil((high + 0.25 - min) / 2) / 2
    : Math.ceil(((populated ? high + 3 : f ? 160 : 70) - min) / 20) * 5;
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
      history
        ? span < 240000
          ? Math.round((span * i) / 4000) + "s"
          : Math.round((minutes * i) / 4) + "m"
        : future
          ? Math.round((((span + future) * i) / 4 - span) / 60000) + "m"
          : i === 4
            ? "Now"
            : "−" + (minutes * (4 - i)) / 4 + "m",
      24 + (i * (w - (history ? 57 : 50))) / 4,
      h - 2,
    );
  }
  ["#dc4524", "#267eac", "#85867f", "#40865b"].forEach((color, j) => {
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash(j >= 2 ? [6, 4] : []);
    ctx.beginPath();
    let last = -Infinity;
    for (const p of rows) {
      const v = p[j + 1];
      if (v === undefined || !Number.isFinite(v)) {
        last = -Infinity;
        continue;
      }
      const x = w - 4 - ((now + future - p[0]) / (span + future)) * (w - 42),
        y = 10 + (1 - (unit(v) - min) / (4 * step)) * (h - 38);
      if (p[0] - last > (j === 3 ? 45000 : gap)) {
        ctx.moveTo(x, y);
        ctx.fillRect(x - 2, y - 2, 4, 4);
      } else ctx.lineTo(x, y);
      if (p === rows.at(-1) || (!history && j < 3 && p === points.at(-1)))
        ctx.fillRect(x - 2, y - 2, 4, 4);
      last = p[0];
    }
    ctx.stroke();
  });
}
