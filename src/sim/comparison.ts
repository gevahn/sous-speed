import type { steakRun } from "./steakRun";
import { plotSession } from "../chart";
import { celsius, type Temperature } from "../temperature";
import { fanBath } from "./fanBath";
export function comparison(display: () => Temperature) {
  const panel = document.createElement("article");
  panel.className = "pane";
  panel.id = "comparison";
  panel.innerHTML = `
<div class="row">1½″ steak · 10 L fan bath <small>Model</small></div>
<p id="conditions"></p>
<label>Strategy<select id="strategy"><option value="candidate">Faster · experimental</option><option value="current">Current controller</option><option value="constant">Constant bath</option></select></label>
<div class="fields"><label>Cooling<select id="lossScale"><option value="1">Measured</option><option value=".75">75%</option><option value=".5">50%</option></select></label>
<label>Heat diffusion<select id="alpha"><option value="1.3e-7">Typical</option><option value="1.1e-7">Slower</option><option value="1.4e-7">Faster</option><option value="1.5e-7">Fastest</option></select></label></div>
<p role="status" id="runStatus"></p>
<div id="modelResult" hidden>
<div class="temperatures"><div>To target<b id="arrival"></b></div><div>Peak core<b id="peak"></b></div><div>¼″ deep<b id="layer"></b></div></div>
<div class="legend"><i></i>Bath<i class="blue"></i>Core<span></span>Setpoint</div>
<canvas aria-label="Predicted steak and bath temperatures after insertion"></canvas>
<p id="timeline"></p>
<p id="fallback"></p></div>
<p>Simulated from insertion into preheated water. Only the water was measured. No cooker commands. The accelerated device demo below runs separately.</p>`;
  document.querySelector("#note")!.after(panel);
  const canvas = panel.querySelector("canvas")!;
  const find = (id: string) => panel.querySelector<HTMLElement>("#" + id)!;
  const pick = (id: string) => (find(id) as HTMLSelectElement).value;
  let result: ReturnType<typeof steakRun> | undefined;
  function draw() {
    const d = display(),
      temp = d.format;
    find("conditions").textContent =
      temp(celsius(40), 0) +
      " → " +
      temp(celsius(130), 0) +
      " · " +
      d.rate(fanBath.controllerRate) +
      " calibrated · Fahrenheit Nano";
    if (!result) return;
    const r = result;
    const mins = (n: number) => n.toFixed(1) + " min";
    find("modelResult").hidden = false;
    find("arrival").textContent = r.exact === null ? "—" : mins(r.exact);
    find("peak").textContent = temp(r.peak, 2);
    find("layer").textContent = temp(r.band, 2);
    find("runStatus").textContent = r.goal
      ? "Met the 45–60 min goal with less than " +
        d.difference(1 / 1.8, 1) +
        " core overshoot."
      : r.reason
        ? "Controller fallback triggered."
        : "Outside the time or overshoot goal.";
    const rows = r.trace
      .filter(
        ([t]) =>
          t <= (r.exact === null ? 120 : Math.max(80, r.exact + 15)) * 60,
      )
      .map(([t, bath, center, set]): [number, number, number, number] => [
        t * 1000,
        bath,
        center,
        set,
      ]);
    plotSession(canvas, rows, d.unit === "F", 31000);
    find("timeline").textContent =
      "Start " +
      temp(rows[0][3]) +
      (r.ride >= 0 ? " · First drop " + mins(r.ride) : "") +
      (r.minutes
        ? " · " + temp(celsius(129), 0) + " at " + mins(r.minutes)
        : "") +
      (r.exact === null ? " · Exact target not reached in 4 h." : "");
    find("fallback").textContent = r.reason
      ? "Simulated fallback · " + r.reason
      : "";
  }
  let worker: Worker | undefined;
  function run() {
    worker?.terminate();
    result = undefined;
    find("modelResult").hidden = true;
    find("runStatus").textContent = "Running simulation…";
    draw();
    const task = new Worker(new URL("./steak.worker.ts", import.meta.url), {
      type: "module",
    });
    worker = task;
    task.onmessage = (e) => {
      if (worker === task) {
        result = e.data;
        draw();
      }
      task.terminate();
    };
    task.onerror = () => {
      if (worker === task)
        find("runStatus").textContent = "Simulation failed. Reload to retry.";
      task.terminate();
    };
    task.postMessage({
      strategy: pick("strategy"),
      alpha: Number(pick("alpha")),
      lossScale: Number(pick("lossScale")),
    });
  }
  panel.onchange = run;
  new ResizeObserver(draw).observe(canvas);
  run();
  return draw;
}
