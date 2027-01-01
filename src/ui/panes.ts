import { loadRows, storeRows } from "../control/logStorage";
import { shareText } from "./share";
import { duration } from "../control/longCook";
import { plotSession, sessionPoints } from "./chart";
import { temperature, celsius, type Temperature } from "../temperature";
import { coolingAt, type Bath } from "../control/cooling";
export function panes(mock: boolean) {
  const key = "sous-speed:v2:" + (mock ? "demo" : "live");
  const warning = document.createElement("p");
  warning.setAttribute("role", "alert");
  warning.hidden = true;
  document.getElementById("note")!.before(warning);
  function storageWarning(message: string) {
    warning.hidden = false;
    if (warning.textContent !== message) warning.textContent = message;
  }
  function unreadable() {
    if (!warning.hidden) return;
    storageWarning(
      "Some saved data could not be read. Check the cooker and verify your settings before continuing.",
    );
  }
  function get<T>(name: string, fallback: T): T {
    try {
      const value = JSON.parse(localStorage.getItem(key + name) ?? "null");
      if (value == null) return fallback;
      if (
        (name === "long" || name === "latestProbeHistory") &&
        value.history?.samples?.blocksV1
      ) {
        value.history.samples = loadRows(value.history.samples.blocksV1);
      }
      if (typeof fallback !== "string" || typeof value === "string")
        return value;
    } catch {
      // Storage access itself can throw when blocked by the browser.
    }
    unreadable();
    return fallback;
  }
  function save(name: string, value: unknown) {
    try {
      if ((name === "long" || name === "latestProbeHistory") && value) {
        const c = value as import("../control/longCook").Checkpoint;
        if (c.history)
          value = {
            ...c,
            history: { ...c.history, samples: storeRows(c.history.samples) },
          };
      }
      localStorage.setItem(key + name, JSON.stringify(value));
      return true;
    } catch {
      storageWarning(
        "Storage is full or unavailable. Changes may be lost on reload. Export logs before leaving.",
      );
      return false;
    }
  }
  const note = document.querySelector("#note")!;
  note.insertAdjacentHTML(
    "afterend",
    `
<div class="tabs"><button data-page="manual">Manual</button><button data-page="cook">Cook</button><button data-page="cal">Calibration</button><button data-page="logs">Logs</button></div>
<div id="resume" hidden></div>
<article class="pane" id="cook" hidden>
<div id="cookModes" class="row"><button id="speedMode" aria-pressed="true">Speed cook</button><button id="longMode" aria-pressed="false">Long cook</button></div>
<div id="longPanel" hidden>
<div class="row"><strong>Cross-cut beef shank</strong><small id="holdPhase">Setup</small></div>
<div id="holdSetup">
<div class="holdFields">
<label>Bath <span id="holdUnit"></span><input type="number" inputmode="decimal" id="holdTarget" step="0.1" value="155"></label>
<label>Hours at temp<input type="number" inputmode="decimal" id="holdHours" min="0.25" max="72" step="0.25" value="24"></label>
</div>
<label>Core sensor<select id="holdSensor"><option value="">Coldest in meat</option>${Array.from({ length: 6 }, (_, i) => `<option value="${i}">T${i + 1}</option>`).join("")}</select></label>
<p>Insert into the thickest meat, clear of bone and air pockets. Check the selected sensor before locking it. Use a fully charged probe rated for this immersion.</p>
</div>
<label class="row"><input type="checkbox" id="holdSlow"> Low power · allow screen sleep</label>
<label id="holdInterval" hidden>Probe check-in<select id="holdMinutes"><option value="1">Every minute</option><option value="5">Every 5 minutes</option><option value="0">Frequent reads</option></select></label>
<p id="holdPower"></p>
<div id="holdProgress" hidden>
<div class="livePair"><span>Bath <b id="holdWater"></b></span><span id="holdPin"></span><span><span id="holdCoreLabel">Core</span> <b id="holdCore"></b></span></div>
<div class="holdMeter"><span id="holdTimeLabel">Verified time at temperature</span><b id="heldTime"></b><div id="holdSplit"></div><progress id="heldBar" max="1" value="0"></progress><div id="holdRemaining"></div></div>
<p id="holdTotal"></p>
<p id="holdRecovered" role="status"></p>
<details id="holdComparison" class="holdComparison" hidden></details>
<button id="holdExport" hidden>Recovered readings CSV</button>
</div>
<p id="holdRules"></p>
<p id="holdStatus" role="status"></p>
<button id="holdStart"></button>
<button id="holdClear" hidden>Archive interrupted cook</button>
<p class="holdCaution">Keep this page visible and sound on for live alerts. Chrome can suspend Bluetooth and alarms during sleep. Check water level regularly. Timing alone cannot verify food safety.</p>
<button id="testAlert">Test alarm</button>
<details id="holdHistory" hidden><summary>Cook events</summary><ol id="holdEvents"></ol></details>
</div>
<div id="speedPanel">
<div class="row">Automatic control <small id="phase">Idle</small></div>
<p id="modeInfo"></p><div id="autoSetup" hidden>
<strong>Next step</strong>
<p id="checksNeeded"></p>
<button id="goChecks">Open calibration</button>
</div>
<div id="recipe"><div class="fields foodFields">
<label>Protein<select id="protein"><option>Beef</option><option>Chicken</option></select></label>
<label>Cut<select id="cut"></select></label>
<label>Doneness<select id="doneness"></select></label>
</div>
<div id="cookTarget"></div><p id="cutTip"></p>
<div id="tradeoff">
<div class="row"><label for="boost">Speed &amp; evenness</label><b id="balance"></b></div>
<input id="boost" type="range" min="0" max="18" step="1" value="10" aria-describedby="speed">
<div class="row ends"><span>Constant bath</span><span>Fastest</span></div>
<div class="temperatures"><div>Center target<b id="centerTarget"></b></div><div>¼″ peak goal<b id="outerGoal"></b></div><div>Bath cap<b id="bathCap"></b></div></div>
<section id="cookPreview" hidden aria-label="Cooking simulation">
<div class="row"><strong id="previewTitle">Cook estimate</strong><small>Simulation</small></div>
<p id="previewStatus" role="status"></p>
<div id="prediction" hidden>
<div class="row" id="previewTimes"><span id="timeGoal"></span><b id="nearTime"></b></div>
<div id="comparisonTimes"></div><p id="exactTimes"></p>
<svg viewBox="0 0 300 116" id="sectionView" role="img" aria-label="Predicted peak temperature by depth">
<defs><linearGradient id="heatBands" x1="0" y1="0" x2="0" y2="1"></linearGradient></defs>
<path d="M6 57Q6 18 29 16Q63 13 108 17Q140 17 142 51Q146 89 121 98Q96 104 31 100Q5 99 6 57Z" fill="url(#heatBands)" stroke="#814332" stroke-width="1.4"/>
<g id="peakLabels"></g>
</svg>
<p id="modelWarning"></p>
</div>
<p id="assumptions"></p></section>
<p id="speed"></p>
</div>
<p class="foodNote"><span id="foodSafety"></span> <a href="https://www.foodsafety.gov/food-safety-charts/safe-minimum-internal-temperatures" target="_blank" rel="noopener">USDA guidance</a></p>
<label>Cook profile<select id="preset"><option value="standard">Custom</option><option value="steak">1½-inch steak · 10 L ${mock ? "fan off" : "with fan"}</option></select></label><p id="steakInfo" hidden></p><div class="fields">

<label>Pot<select id="pot"></select></label>
<label>Water (L)<input id="litres" type="number" min="6" max="12" value="10"></label><label>Thickness (in, optional)<input type="number" min="0.6" max="2.9" step="0.1" id="thickness" placeholder="Auto"></label></div>
<details class="placement"><summary>Probe placement · 25–35° from flat</summary>
<svg viewBox="0 0 320 135" role="img" aria-label="Probe at 30 degrees into the thickest section with tip beyond center"><rect x="10" y="53" width="300" height="76" rx="32" fill="#ebafa0"/><path d="M15 91H305" stroke="#9b4935" stroke-dasharray="5 4"/><path d="M106 109L264 18" stroke="#363e44" stroke-width="7"/><path d="M224 41L282 8" stroke="#ecac21" stroke-linecap="round" stroke-width="13"/><path d="M112 105L225 40" stroke="white" stroke-width="4" stroke-dasharray="3 13"/><text x="126" y="41" font-size="15">30°</text></svg>
<p>Use the thickest part. Insert just past the middle. Choose a cap you can accept at the thinnest part. Tie uneven roasts and keep pieces apart. If you can’t reach the coldest point use a constant bath.</p></details>
</div><p id="profile"></p><p id="remind" role="status"></p>
<p id="limits"></p><button id="begin">Start automatic</button><div id="tracking"><div class="livePair"><span>Bath <b id="liveBath"></b></span><span>Core <b id="liveCore"></b></span></div><div class="meta">Commanded setpoint <b id="suggest">—</b></div><div class="meta">Estimated time to target <b id="eta">—</b></div>
<div id="corePanel" hidden>
<div class="row">Core sensor <small id="lockState"></small></div>
<p id="coreHelp"></p>
<div id="channels" role="group" aria-label="Core sensor, tip to handle">${Array.from({ length: 6 }, (_, i) => `<button type="button" id="channel${i}">T${i + 1}<b id="reading${i}"></b></button>`).join("")}</div>
<button id="autoCore" hidden>Use coldest again</button>
</div>
<p id="guide" role="status"></p>
<button id="insert" hidden>Food added · Begin tracking</button><button hidden id="dial">Simulate knob override</button><button id="loss" hidden>Simulate cooker disconnect</button>
</div><p>Reaching the target does not confirm pasteurization.</p></div>
</article>
<article class="pane" id="cal" hidden>
<details id="btLab"><summary>Bluetooth diagnostics · Probe</summary>
<p>Compare broadcasts with direct reads for 60 seconds. Keep this page visible. No heating or probe commands beyond reading status.</p>
<div class="row"><b id="btPhase">Ready</b><small id="btTime">60 s</small></div>
<progress id="btBar" max="60" value="0" aria-label="Bluetooth test elapsed"></progress>
<div class="btPair">
<div><strong>Advertisements</strong><b id="advTemp">—</b><small id="advMode">T1 · tip</small><p id="advStats"></p></div>
<div><strong>Direct reads</strong><b id="readTemp">—</b><small id="readMode">T1 · tip</small><p id="readStats"></p></div>
</div>
<p id="btHint" role="status">Start with the probe near the phone. Choose the thermometer itself.</p>
<button id="btStart">Compare for 60 seconds</button>
<button id="btEnd" hidden>Finish early</button>
<div id="btResults" hidden>
<button id="btCopy">Copy summary</button>
<button id="btShare">Share report</button>
<button id="btSave">Save</button>
<details><summary>Report preview</summary><div id="btText"></div></details></div>
<p id="btMessage" role="status"></p>
<p class="btFine">T1 is the tip in both columns. Times are recorded by your phone. Repeated broadcasts can carry the same measurement. Only direct probe status feeds the cooker.</p>
</details>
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
<button id="report">Download test report</button><button id="shareHardware">Share test report</button>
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
<article class="pane" id="logs" hidden><div class="row">Session logs</div><p>Stored on this device. CSV temperatures are in °C. Simulation and Bluetooth histories are separate.</p><details id="pastComparison" class="holdComparison" hidden></details><button id="pastRecovery" hidden>Latest recovered probe readings · CSV</button><div id="history"></div></article>`,
  );
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  field("probeDots").innerHTML = Array.from(
    { length: 8 },
    (
      _,
      i,
    ) => `<g id="dot${i}" transform="translate(${i === 7 ? 298 : 24 + 33 * i} 37)">
    <text y="-22" text-anchor="middle">T${i + 1}</text>
    <path d="M0 -18V-10" stroke="#b3b6ae"/>
    <circle class="lockRing" r="10"/><circle class="spot" r="5.5"/>
  </g>`,
  ).join("");
  function tab(page: string) {
    const manual = page === "manual";
    const controls = document.querySelector<HTMLElement>(".control")!;
    controls.hidden = !manual;
    document.querySelector<HTMLElement>(".chart")!.hidden =
      !manual && page !== "cook";
    if (page === "cook") field("cookTarget").append(field("targetControls"));
    else controls.querySelector(".row")!.after(field("targetControls"));
    if (manual) field("start").after(field("stop"));
    else field("info").before(field("stop"));
    if (manual || page === "cook") {
      document.querySelector(".tabs")!.after(field("instruments"));
      field("instruments").after(
        field("scaleCard"),
        document.querySelector(".bleHelp")!,
      );
      if (!mock) save("home", page);
    } else {
      field("logs").after(
        field("instruments"),
        field("scaleCard"),
        document.querySelector(".bleHelp")!,
      );
    }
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
    document.dispatchEvent(new Event("pagechange"));
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-page]"))
    b.onclick = () => tab(b.dataset.page!);
  tab(mock || get<string>("home", "cook") === "manual" ? "manual" : "cook");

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
  const pots: Record<string, Bath> = Object.create(null);
  const stored = get<Record<string, Bath>>("baths2", {});
  function validBath(name: string, b: Bath) {
    return (
      name.trim() &&
      !(name in Object.prototype) &&
      b &&
      typeof b.container === "string" &&
      b.container.trim() &&
      Number.isFinite(b.litres) &&
      b.litres >= 6 &&
      b.litres <= 12 &&
      [b.lid, b.sleeve, b.fan].every((v) => typeof v === "boolean") &&
      Number.isFinite(b.rate) &&
      b.rate > 0 &&
      Number.isFinite(b.gradient) &&
      b.gradient >= 0
    );
  }
  if (typeof stored !== "object" || Array.isArray(stored)) unreadable();
  else
    for (const [name, bath] of Object.entries(stored)) {
      if (validBath(name, bath)) pots[name] = bath;
      else unreadable();
    }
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
    const selected = get("selected2", "");
    field("pot").value = Object.hasOwn(pots, selected) ? selected : "";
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
    if (!validBath(name, rate) || !save("baths2", { ...pots, [name]: rate }))
      return false;
    pots[name] = rate;
    save("selected2", name);
    refresh();
    update();
    return true;
  }
  type Log = { id: string; title: string; lines: string[] };
  const savedLogs = get<Log[]>("history", []);
  const history = Array.isArray(savedLogs)
    ? savedLogs.filter(
        (h) =>
          h &&
          typeof h.id === "string" &&
          Number.isFinite(Date.parse(h.id)) &&
          typeof h.title === "string" &&
          Array.isArray(h.lines) &&
          h.lines.every((line: unknown) => typeof line === "string"),
      )
    : [];
  if (!Array.isArray(savedLogs) || savedLogs.length !== history.length)
    unreadable();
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
    plotSession(
      chart,
      rows,
      scale.unit === "F",
      selected?.dataset.long === "true" ? 75000 : 7500,
    );
    const bath = rows.flatMap((r) => (r[1] === undefined ? [] : [r[1]]));
    summary.textContent =
      scale.symbol +
      " · " +
      rows.length +
      " samples" +
      (bath.length
        ? " · Peak bath " +
          scale.format(bath.reduce((a, b) => Math.max(a, b))) +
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
      if (h.title.startsWith("Long cook") && h.lines.length > 1) {
        const col = h.lines[0].split(",").indexOf("verifiedSeconds");
        const seconds = Number(h.lines.at(-1)?.split(",")[col]);
        if (Number.isFinite(seconds))
          label.textContent +=
            " · " + duration(seconds * 1000) + " measured at temperature";
        const probeCol = h.lines[0].split(",").indexOf("probeOnlySeconds");
        const probeOnly = Number(h.lines.at(-1)?.split(",")[probeCol]);
        if (probeOnly > 0)
          label.textContent +=
            " + " + duration(probeOnly * 1000) + " probe only";
        const modelCol = h.lines[0].split(",").indexOf("estimatedSeconds");
        const estimated = Number(h.lines.at(-1)?.split(",")[modelCol]);
        if (Number.isFinite(estimated) && estimated > 0)
          label.textContent +=
            " + " + duration(estimated * 1000) + " estimated";
      }
      csv.textContent = "CSV";
      csv.onclick = () =>
        download("session-" + Date.parse(h.id) + ".csv", h.lines.join("\n"));
      del.textContent = "Delete";
      del.disabled = active === h;
      del.onclick = () => {
        if (h !== active && confirm("Delete this log?")) {
          if (
            !save(
              "history",
              history.filter((item) => item !== h),
            )
          )
            return;
          history.splice(history.indexOf(h), 1);
          list();
        }
      };
      const graph = document.createElement("button");
      graph.dataset.long = String(h.title.startsWith("Long cook"));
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
      const share = document.createElement("button");
      share.textContent = "Share";
      share.onclick = async () => {
        share.textContent = await shareText(
          "session-" + Date.parse(h.id) + ".csv",
          h.lines.join("\n"),
        );
      };
      row.append(label, graph, csv, share, del);
      if (graph.dataset.long === "true" && active !== h && h.lines.length > 1) {
        const index = h.lines[0].split(",").indexOf("alerts");
        const events = document.createElement("details"),
          title = document.createElement("summary"),
          entries = document.createElement("ol");
        for (const line of h.lines.slice(1)) {
          const fields = line.split(",");
          if (!fields[index]) continue;
          const li = document.createElement("li");
          li.textContent =
            new Date(fields[0]).toLocaleString() + " · " + fields[index];
          entries.append(li);
        }
        if (entries.childElementCount) {
          title.textContent = "Cook events (" + entries.childElementCount + ")";
          events.append(title, entries);
          row.append(events);
        }
      }
      field("history").append(row);
    }
  }
  list();
  function start(title: string) {
    active = {
      title,
      id: new Date().toISOString(),
      lines: [
        "time,T1,T2,T3,T4,T5,T6,T7,T8,coreSensor,bath,sent,readback,state,alerts,suggested,probeEstimate,center,tauSeconds,fitRMSE,uncertainty,quarterInch,probeSeconds,cut,diffusivityMM2s,requestedBoostF,controlMode,reportedCoreSensor,meatCount,probeMode,predictionState,probeStatus,fitSource,fitGood,lockedCoreSensor,thicknessMM,verifiedSeconds,holdHours,estimatedSeconds,modeledCoreC,probeOnlySeconds,targetC,coolingFPerMin,projectedPeakC,projectedQuarterInchPeakC,forecastHeatingFPerMin",
      ],
    };
    history.unshift(active);
    save("history", history);
    list();
  }
  function row(values: unknown[]) {
    if (active) {
      // Keep a single record per line for the graph and replay readers.
      const cells = values.map((v) =>
        typeof v === "string" ? v.replace(/[,\r\n]/g, " ") : v,
      );
      active.lines.push([new Date().toISOString(), ...cells].join(","));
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
    shareText,
    pots,
    record,
    start,
    row,
    end,
  };
}
