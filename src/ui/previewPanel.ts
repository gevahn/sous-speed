import { fanWatts, type PreviewInput, type PreviewResult } from "../sim/preview";
import { celsius, type Temperature } from "../temperature";
const node = (id: string) => document.getElementById(id)!;
const set = (id: string, s: string) => (node(id).textContent = s);
const cache = new Map<string, PreviewResult>();
let key = "",
  shown = "",
  worker: Worker | undefined,
  timer = 0;
let display: Temperature;
function section(
  result: PreviewResult["selected"],
  input: PreviewInput,
  d: Temperature,
) {
  const values = result.peaks;
  // Each depth reaches its own maximum at a different time.
  const bands = [...values.slice(1).reverse(), ...values];
  node("heatBands").innerHTML = bands
    .map((v, i) => {
      const t = Math.sqrt(
        Math.max(0, Math.min(1, ((v - input.cfg.target) * 1.8) / 12)),
      );
      const color =
        input.cfg.cut === "breast" || input.cfg.cut === "thigh"
          ? [255, 231, 202].map((n, j) => n - Math.round(t * [70, 108, 125][j]))
          : [189, 57, 78].map((n, j) =>
              Math.round(n + ([254, 195, 122][j] - n) * t),
            );
      return `<stop offset="${i / (bands.length - 1)}" stop-color="rgb(${color})"/>`;
    })
    .join("");
  const labels: [number, string, number][] = [
    [16, "Surface", values.at(-1)!],
    [16 + (84 * 0.25) / input.inch, "¼″ deep", result.band],
    [58, "Center", values[0]],
  ];
  node("peakLabels").innerHTML = labels
    .map(([y, name, v], i) => {
      const line = 18 + i * 39,
        x = 45 + i * 30;
      return `<path d="M${x} ${y} H139 L157 ${line} H166" stroke="#45392f" fill="none"/><circle cx="${x}" cy="${y}" r="3" fill="white" stroke="#45392f"/><text x="171" y="${line + 4}" font-size="12">${name}</text><text x="298" y="${line + 5}" text-anchor="end" font-size="15" font-weight="600">${d.format(v)}</text>`;
    })
    .join("");
  node("sectionView").setAttribute(
    "aria-label",
    "Predicted peaks. " +
      labels.map(([, label, v]) => label + " " + d.format(v)).join(", "),
  );
}
function draw(input: PreviewInput, result: PreviewResult) {
  const d = display,
    { selected: s, alternate: a } = result;
  const fan = input.bath?.fan ?? false;
  const off = fan ? a : s,
    on = fan ? s : a;
  const mins = (v: number) =>
    v ? v.toFixed(1) + " min" : "Not reached in 4 h";
  set("previewStatus", "");
  node("prediction").hidden = false;
  node("prediction").removeAttribute("aria-busy");
  set("timeGoal", "Within " + d.difference(1 / 1.8) + " of target");
  set("nearTime", mins(s.minutes));
  const diff =
    off && on && off.minutes && on.minutes
      ? Math.round(
          (Number(off.minutes.toFixed(1)) - Number(on.minutes.toFixed(1))) * 10,
        ) / 10
      : undefined;
  set(
    "comparisonTimes",
    !a
      ? "Save a matching fan-off calibration to compare."
      : (fan ? "Fan off" : "Fan on") +
          " · " +
          mins(a.minutes) +
          (diff === undefined
            ? ""
            : Math.abs(diff) < 0.5
              ? " · Similar timing"
              : " · " +
                Math.abs(diff) +
                " min " +
                ((fan ? diff < 0 : diff > 0) ? "faster" : "slower")),
  );
  section(s, input, d);
  const exact = (x: typeof s) =>
    x.exact ? x.exact.toFixed(1) + " min" : "Not reached in 4 h";
  set(
    "exactTimes",
    "To " +
      d.format(input.cfg.target) +
      " · " +
      exact(s) +
      (a ? " here, " + exact(a) + (fan ? " fan off" : " fan on") : ""),
  );
  const note =
    (s.reason ? "Selected bath · " + s.reason + " " : "") +
    (a?.reason ? "Comparison · " + a.reason : "");
  set("modelWarning", note ? "Simulated fallback. " + note : "");
  const assumptions = [
    input.inch + "″ thick",
    d.format(celsius(40), 0) + " start",
    "preheated " + input.litres + " L bath",
    (input.reference
      ? "Measured fan off"
      : input.bath
        ? fan
          ? "Fan on"
          : "Fan off"
        : "Assumed cooling") +
      " " +
      d.rate(s.rate),
  ];
  set(
    "assumptions",
    assumptions.join(" · ") +
      ". " +
      (a
        ? (input.paired
            ? "Matching calibration"
            : "Hypothetical fan adds " + fanWatts + " W of cooling") +
          " (" +
          d.rate(a.rate) +
          "). "
        : "") +
      "Color shows excess heat. Peaks occur at different times.",
  );
}
export function renderPreview(input: PreviewInput | undefined, d: Temperature) {
  display = d;
  const next = input ? JSON.stringify(input) : "";
  if (key === next && shown === d.unit) return;
  shown = d.unit;
  key = next;
  window.clearTimeout(timer);
  worker?.terminate();
  worker = undefined;
  node("cookPreview").hidden = !input;
  if (!input) return;
  set("previewTitle", "Time & peak heat");
  const hit = cache.get(key);
  if (hit) {
    draw(input, hit);
    return;
  }
  node("prediction").setAttribute("aria-busy", "true");
  set("assumptions", "");
  set("previewStatus", "Estimating cook time and peak heat…");
  timer = window.setTimeout(() => {
    const fail = () => {
      if (key !== next) return;
      worker?.terminate();
      worker = undefined;
      node("prediction").hidden = true;
      set(
        "previewStatus",
        "Preview unavailable. Check settings or reload when idle.",
      );
    };
    try {
      const task = new Worker(
        new URL("../sim/preview.worker.ts", import.meta.url),
        { type: "module" },
      );
      worker = task;
      task.onmessage = ({ data }: { data: PreviewResult }) => {
        if (task !== worker) return;
        task.terminate();
        worker = undefined;
        if (cache.size >= 32) cache.delete(cache.keys().next().value!);
        cache.set(next, data);
        draw(input, data);
      };
      task.onerror = fail;
      task.postMessage(input);
    } catch {
      fail();
    }
  }, 120);
}
