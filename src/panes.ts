import { plotSession, sessionPoints } from "./chart";
import { temperature, celsius, type Temperature } from "./temperature";
import { coolingAt, type Bath } from "./control/cooling";
export function panes(mock: boolean) {
  const key = "sous-speed:v2:" + (mock ? "demo" : "live");
  function get<T>(name: string, fallback: T): T {
    return JSON.parse(localStorage.getItem(key + name) ?? "null") ?? fallback;
  }
  function save(name: string, value: unknown) {
    try {
      localStorage.setItem(key + name, JSON.stringify(value));
    } catch {
      document.getElementById("info")!.textContent =
        "Storage full. Export and delete older logs.";
    }
  }
  const note = document.querySelector("#note")!;
  note.insertAdjacentHTML(
    "afterend",
    `
<div class="tabs"><button data-page="manual">Manual</button><button data-page="cook">Cook</button><button data-page="cal">Calibration</button><button data-page="logs">Logs</button></div>
<div id="resume" hidden></div>
<article class="pane" id="cook" hidden>
<div class="row">Automatic control <small id="phase">Idle</small></div>
<p id="modeInfo"></p><div id="autoSetup" hidden>
<strong>Before automatic control</strong>
<p id="checksNeeded"></p>
<button id="goChecks">Open calibration</button>
</div>
<div class="fields foodFields">
<label>Protein<select id="protein"><option>Beef</option><option>Chicken</option></select></label>
<label>Cut<select id="cut"></select></label>
<label>Doneness<select id="doneness"></select></label>
</div>
<p id="cutTip"></p>
<div id="tradeoff">
<div class="row"><label for="boost">Speed &amp; evenness</label><b id="balance"></b></div>
<input id="boost" type="range" min="8" max="18" step="1" value="10" aria-describedby="speed">
<div class="row ends"><span>Most even</span><span>Fastest</span></div>
<div class="temperatures"><div>Center target<b id="centerTarget"></b></div><div>¼″ peak goal<b id="outerGoal"></b></div><div>Bath cap<b id="bathCap"></b></div></div>
<p id="speed"></p>
</div>
<p class="foodNote"><span id="foodSafety"></span> <a href="https://www.foodsafety.gov/food-safety-charts/safe-minimum-internal-temperatures" target="_blank" rel="noopener">USDA guidance</a></p>
<label>Cook profile<select id="preset"><option value="standard">Custom</option><option value="steak">1½-inch steak · 10 L ${mock ? "fan off" : "with fan"}</option></select></label><p id="steakInfo" hidden></p><div class="fields">

<label>Pot<select id="pot"></select></label>
<label>Water (L)<input id="litres" type="number" min="6" max="12" value="10"></label><label>Thickness (in, optional)<input type="number" min="0.6" max="2.9" step="0.1" id="thickness" placeholder="Auto"></label></div>
<details class="placement"><summary>Probe placement · 25–35° from flat</summary>
<svg viewBox="0 0 320 135" role="img" aria-label="Probe at 30 degrees into the thickest section with tip beyond center"><rect x="10" y="53" width="300" height="76" rx="32" fill="#ebafa0"/><path d="M15 91H305" stroke="#9b4935" stroke-dasharray="5 4"/><path d="M106 109L264 18" stroke="#363e44" stroke-width="7"/><path d="M224 41L282 8" stroke="#ecac21" stroke-linecap="round" stroke-width="13"/><path d="M112 105L225 40" stroke="white" stroke-width="4" stroke-dasharray="3 13"/><text x="126" y="41" font-size="15">30°</text></svg>
<p>Use the thickest part. Insert just past the middle. Choose a cap you can accept at the thinnest part. Tie uneven roasts and keep pieces apart. If you can’t reach the coldest point use a constant bath.</p></details>
<p id="profile"></p><p id="remind" role="status"></p>
<p id="limits"></p><div class="meta">Commanded setpoint <b id="suggest">—</b></div><div class="meta">Estimated time to target <b id="eta">—</b></div>
<div id="corePanel" hidden>
<div class="row">Core sensor <small id="lockState"></small></div>
<p id="coreHelp"></p>
<div id="channels" role="group" aria-label="Core sensor, tip to handle">${Array.from({ length: 6 }, (_, i) => `<button type="button" id="channel${i}">T${i + 1}<b id="reading${i}"></b></button>`).join("")}</div>
<button id="autoCore" hidden>Use coldest again</button>
</div>
<p id="guide" role="status"></p>
<button id="begin">Start automatic</button><button id="insert" hidden>Food added · Begin tracking</button><button hidden id="dial">Simulate knob override</button><button id="finish" hidden>End session and stop</button><button id="loss" hidden>Simulate cooker disconnect</button>
<p>Reaching the target does not confirm pasteurization.</p>
</article>
<article class="pane" id="cal" hidden>
<div class="row">Hardware testing <small id="count"></small></div>

<progress id="progress" max="9" value="0" aria-label="Completed hardware checks"></progress>
<div id="wizard">
<h3 id="stageTitle"></h3><p id="stageText"></p>
<div class="telemetry"><b id="liveTest"></b><div id="metrics"></div></div>
<div id="pair"><button id="pairNano">Connect cooker</button><button id="pairProbe">Connect probe</button></div>
<label id="closure" hidden>After closing the page<select id="outcome"><option value="">Select an observation</option><option>Kept running at the same setpoint</option><option>Stopped on its own</option><option>Changed setpoint or showed an alert</option></select></label>
<p role="status" id="testStatus"></p>
<button id="nextTest"></button><button id="alreadyDone" hidden>Already done · Skip</button><button id="cancelTest" hidden>Cancel test</button>
</div>
<details class="evidence"><summary>Steps and recorded results</summary><div id="historySteps"></div><button id="restartGuide">Restart hardware tests</button></details>
<label>Additional notes (optional)<textarea rows="2" id="notes" placeholder="Firmware, physical observations or unexpected behavior"></textarea></label>
<button id="report">Download test report</button>
<div id="cooldown">
<div class="row">Pot cooldown <small id="coolPhase">Setup</small></div>
<p>Plain water only. This test uses the Nano alone. <span id="coolTargets"></span></p>
<p>Stay nearby and keep this tab visible. Keep the fan and cord away from water. Use a GFCI outlet. Match the pot, fill and accessories you plan to cook with.</p>
<div class="fields"><label>Setup name (optional)<input id="name" maxlength="40" placeholder="Automatic"></label><label>Container<input id="container" maxlength="50" value="12 qt tub"></label><label>Water (L)<input type="number" min="6" max="12" id="volume" value="10"></label></div>
<div class="options"><label><input id="lid" type="checkbox"> Lid</label><label><input id="sleeve" type="checkbox"> Sleeve</label><label><input id="fan" type="checkbox"> Fan</label></div>
<progress id="coolProgress" aria-label="Pot cooldown progress" max="100" hidden></progress>
<p id="fit" role="status"></p>
<button id="potConnect" hidden>Connect Nano</button>
<button id="potVerify" hidden>Check Nano display</button>
<button id="potStop" hidden>Stop Nano</button>
<button id="heat" aria-describedby="fit"></button><button id="abort" hidden>Cancel calibration and stop</button>
</div><div id="pots"></div>
</article>
<article class="pane" id="logs" hidden><div class="row">Session logs</div><p>Stored on this device. CSV temperatures are in °C. Simulation and Bluetooth histories are separate.</p><div id="history"></div></article>`,
  );
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  field("probeDots").innerHTML = Array.from(
    { length: 8 },
    (_, i) => `<g id="dot${i}" transform="translate(${i === 7 ? 298 : 24 + 33 * i} 37)">
    <text y="-22" text-anchor="middle">T${i + 1}</text>
    <path d="M0 -18V-10" stroke="#b3b6ae"/>
    <circle class="lockRing" r="10"/><circle class="spot" r="5.5"/>
  </g>`,
  ).join("");
  function tab(page: string) {
    if (page === "cook" || page === "manual")
      document.querySelector(".tabs")!.after(field("instruments"));
    else field("scaleCard").before(field("instruments"));
    for (const id of ["cook", "cal", "logs"]) field(id).hidden = page !== id;
    for (const b of document.querySelectorAll<HTMLButtonElement>("[data-page]"))
      b.classList.toggle("chosen", b.dataset.page === page);
    document.querySelector("h1")!.textContent = (
      {
        manual: "Manual control",
        cal: "Calibration",
        cook: "Cook",
        logs: "Cook logs",
      } as Record<string, string>
    )[page];
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-page]"))
    b.onclick = () => tab(b.dataset.page!);
  tab("manual");

  function update() {
    save("notes", field("notes").value);
  }
  field("notes").value = get("notes", "");
  field("notes").oninput = update;
  function download(name: string, content: string) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const pots = get<Record<string, Bath>>("baths2", {});
  let scale = temperature("F");
  function setScale(d: Temperature) {
    scale = d;
    redraw();
    const heat = d.format(celsius(145)),
      low = d.format(celsius(120));

    field("coolTargets").textContent =
      `The app heats to ${heat}, lowers the setpoint to ${low}, measures cooling to ${d.format(celsius(125))}, then saves the curve and requests Stop.`;
    field("heat").textContent = `Start calibration · ${heat}`;
    drawPots();
  }
  function refresh() {
    field("pot").replaceChildren(new Option("Uncalibrated", ""));
    drawPots();
    for (const name of Object.keys(pots))
      field("pot").append(new Option(name, name));
    field("pot").value = get("selected2", "");
    syncVolume();
  }
  function drawPots() {
    field("pots").replaceChildren();
    for (const [name, rate] of Object.entries(pots)) {
      const p = document.createElement("p");
      const description = [
        rate.container.trim(),
        rate.litres + " L",
        rate.lid ? "lid" : "open",
        rate.sleeve ? "sleeve" : "",
        rate.fan ? "fan" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const used = coolingAt(rate, 130);
      p.textContent =
        (name.startsWith(description) ? name : name + " · " + description) +
        " · Measured " +
        scale.rate(rate.rate) +
        " at " +
        scale.format(celsius(130)) +
        (used === rate.rate ? "" : " · Controller uses " + scale.rate(used));
      field("pots").append(p);
    }
  }
  function syncVolume() {
    const b = pots[field("pot").value];
    if (b) field("litres").value = String(b.litres);
  }
  field("pot").onchange = () => {
    save("selected2", field("pot").value);
    syncVolume();
  };
  refresh();
  function record(name: string, rate: Bath) {
    if (!name || name in Object.prototype) throw Error("Choose another name");
    pots[name] = rate;
    save("selected2", name);
    save("baths2", pots);
    refresh();
    update();
  }
  type Log = { id: string; title: string; lines: string[] };
  const history = get<Log[]>("history", []);
  let active: Log | undefined;
  const panel = document.createElement("div");
  const chart = document.createElement("canvas");
  chart.setAttribute("aria-label", "Session temperatures over elapsed time");
  const legend = document.createElement("div");
  legend.className = "legend";
  const summary = document.createElement("p");
  panel.append(legend, chart, summary);
  let selected: HTMLButtonElement | undefined;
  let rows: ReturnType<typeof sessionPoints> = [];
  function redraw() {
    if (!rows.length || !chart.clientWidth) return;
    plotSession(chart, rows, scale.unit === "F");
    const bath = rows.flatMap((r) => (r[1] === undefined ? [] : [r[1]]));
    summary.textContent =
      scale.symbol +
      " · " +
      rows.length +
      " samples" +
      (bath.length
        ? " · Peak bath " +
          scale.format(Math.max(...bath)) +
          " · Final " +
          scale.format(bath[bath.length - 1])
        : "");
  }
  new ResizeObserver(redraw).observe(chart);
  function closeGraph() {
    panel.remove();
    rows = [];
    if (selected) selected.setAttribute("aria-expanded", "false");
    selected = undefined;
  }
  function list() {
    closeGraph();
    field("history").replaceChildren();
    if (!history.length) field("history").textContent = "No sessions yet.";
    for (const h of history) {
      const row = document.createElement("div"),
        label = document.createElement("p"),
        csv = document.createElement("button"),
        del = document.createElement("button");
      row.className = "entry";
      label.textContent = h.title + " · " + new Date(h.id).toLocaleString();
      csv.textContent = "CSV";
      csv.onclick = () =>
        download("session-" + Date.parse(h.id) + ".csv", h.lines.join("\n"));
      del.textContent = "Delete";
      del.disabled = active === h;
      del.onclick = () => {
        if (h !== active && confirm("Delete this log?")) {
          history.splice(history.indexOf(h), 1);
          save("history", history);
          list();
        }
      };
      const graph = document.createElement("button");
      graph.textContent = "Graph";
      graph.disabled = h === active || h.lines.length < 2;
      graph.setAttribute("aria-expanded", "false");
      graph.onclick = () => {
        const closing = selected === graph;
        closeGraph();
        if (closing) return;
        selected = graph;
        graph.setAttribute("aria-expanded", "true");
        rows = sessionPoints(h.lines, !h.title.startsWith("Calibration · "));
        const has = (i: number) => rows.some((r) => r[i] !== undefined);
        legend.innerHTML =
          (has(1) ? "<i></i>Bath" : "") +
          (has(2) ? '<i class="blue"></i>Core' : "") +
          (has(3) ? "<span></span>Setpoint" : "");
        chart.hidden = !legend.innerHTML;
        summary.textContent = "No temperature readings in this log.";
        row.after(panel);
        redraw();
      };
      row.append(label, graph, csv, del);
      field("history").append(row);
    }
  }
  list();
  function start(title: string) {
    active = {
      title,
      id: new Date().toISOString(),
      lines: [
        "time,T1,T2,T3,T4,T5,T6,T7,T8,coreSensor,bath,sent,readback,state,alerts,suggested,probeEstimate,center,tauSeconds,fitRMSE,uncertainty,quarterInch,probeSeconds,cut,diffusivityMM2s,requestedBoostF,controlMode,reportedCoreSensor,meatCount,probeMode,predictionState,probeStatus,fitSource,fitGood,lockedCoreSensor",
      ],
    };
    history.unshift(active);
    save("history", history);
    list();
  }
  function row(values: unknown[]) {
    if (active) {
      active.lines.push([new Date().toISOString(), ...values].join(","));
      save("history", history);
    }
  }
  function end() {
    active = undefined;
    list();
  }
  return {
    setScale,
    get,
    save,
    field,
    tab,
    download,
    pots,
    record,
    start,
    row,
    end,
  };
}
