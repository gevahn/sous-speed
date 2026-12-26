const checklist = [
  "Nano water temperature and native unit match its display.",
  "Probe readings checked in ice and warm water. Immersion limits confirmed for this generation.",
  "Both devices stayed connected for 60 minutes.",
  "Nano accepted higher and lower setpoints mid-run without stopping.",
  "Probe transmitted from a sealed bag at depth. Longest gap recorded.",
  "Page closure behavior recorded while standing at the Nano controls.",
  "Timer expiry behavior recorded.",
  "ASYNC behavior recorded and raw frames saved from diagnostics.",
];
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
<div class="row">Feedback control <small id="phase">Idle</small></div>
<p>Set the final target in Cooker controls. Shadow suggests changes for you to apply on the Nano. Automatic sends them directly.</p>
<div class="fields"><label>Mode<select id="method"><option>Shadow</option><option>Automatic</option></select></label>
<label>Max boost (°F)<input id="boost" type="number" min="0" max="25" value="15"></label>
<label>Pot<select id="pot"></select></label>
<label>Water (L)<input id="litres" type="number" min="5" max="12" value="8"></label></div>
<p id="limits"></p><div class="meta">Suggested setpoint <b id="suggest">—</b></div><div class="meta">Estimated time to target <b id="eta">—</b></div>
<p id="guide" role="status"></p>
<button id="begin">Start shadow</button><button id="insert" hidden>Food added · Begin tracking</button><button hidden id="dial"></button><button id="finish" hidden>End session</button>
<p>Reaching a core temperature alone does not establish pasteurization. Time at temperature matters, especially for poultry, ground meat and targets below 130°F. <a href="https://ask.fsis.usda.gov/article/What-is-a-safe-internal-temperature-for-cooking-meat-and-poultry" target="_blank" rel="noopener">USDA guidance</a></p>
</article>
<article class="pane" id="cal" hidden>
<div class="row">Hardware testing <small id="count"></small></div>
<p>Use plain water only. Keep the phone awake and stay by the cooker. Use the controls and Bluetooth diagnostics below. Tick each check after observing it.</p>
<p id="metrics"></p>
<div id="checks">${checklist.map((s, i) => '<label><input type="checkbox" id="test' + i + '">' + s + "</label>").join("")}</div>
<label>Test notes<textarea rows="3" id="notes" placeholder="Firmware, probe gap, timer and page closure behavior, ASYNC observations…"></textarea></label>
<button id="report">Download test report</button>
<h3>Pot cooldown</h3><p>Keep the same lid, water level and pot for future runs. Start with plain water and an idle Nano. Heat to 145°F, then lower to 130°F. Leave the water undisturbed until the fit completes.</p>
<label>Pot name<input id="name" maxlength="40" placeholder="8 L stockpot"></label><button id="heat">Heat to 145°F</button><button id="cool" hidden>Lower to 130°F and measure</button><button id="abort" hidden>Cancel calibration and stop</button>
<p id="fit"></p><div id="pots"></div>
<p id="reviewHint"></p><label class="review"><input type="checkbox" id="review">I compared a completed shadow run with the simulation and confirmed the response on this setup.</label>
</article>
<article class="pane" id="logs" hidden><div class="row">Session logs</div><p>Stored on this device. CSV temperatures are in °C. Simulation and Bluetooth histories are separate.</p><div id="history"></div></article>`,
  );
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  function tab(page: string) {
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
  const tests = checklist.map((_, i) => field("test" + i));
  const complete = () =>
    tests.every((t) => t.checked) && !!field("notes").value.trim();
  function update() {
    field("count").textContent =
      tests.filter((t) => t.checked).length + " / " + tests.length;
    save(
      "checks",
      tests.map((t) => t.checked),
    );
    save("notes", field("notes").value);
    if (!complete()) field("review").checked = false;
    save("review", field("review").checked);
  }
  tests.forEach((t, i) => {
    t.checked = get<boolean[]>("checks", [])[i] ?? false;
    t.onchange = update;
  });
  field("notes").value = get("notes", "");
  field("notes").oninput = update;
  field("review").checked = get("review", false);
  field("review").onchange = update;
  update();
  function download(name: string, content: string) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  field("report").onclick = () =>
    download(
      "hardware.txt",
      [
        mock ? "SIMULATION" : "HARDWARE",
        new Date().toISOString(),
        ...tests.map((t, i) => (t.checked ? "[x] " : "[ ] ") + checklist[i]),
        field("metrics").textContent,
        field("notes").value,
        field("pots").textContent,
      ].join("\n"),
    );
  const pots = get<Record<string, number>>("pots", {});
  function refresh() {
    field("pot").replaceChildren(new Option("Uncalibrated", ""));
    field("pots").replaceChildren();
    for (const [name, rate] of Object.entries(pots)) {
      field("pot").append(new Option(name, name));
      const p = document.createElement("p");
      p.textContent = name + " · " + rate.toFixed(2) + " °F/min";
      field("pots").append(p);
    }
    field("pot").value = get("selected", "");
  }
  field("pot").onchange = () => save("selected", field("pot").value);
  refresh();
  function record(name: string, rate: number) {
    if (!name || name in Object.prototype) throw Error("Choose another name");
    save("shadow", "");
    pots[name] = rate;
    save("selected", name);
    save("pots", pots);
    refresh();
    field("review").checked = false;
    update();
  }
  type Log = { id: string; title: string; lines: string[] };
  const history = get<Log[]>("history", []);
  let active: Log | undefined;
  function list() {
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
      row.append(label, csv, del);
      field("history").append(row);
    }
  }
  list();
  function start(title: string) {
    active = {
      title,
      id: new Date().toISOString(),
      lines: [
        "time,T1,T2,T3,T4,T5,T6,T7,T8,coreSensor,bath,sent,readback,state,alerts,suggested",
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
  return { get, save, field, tab, complete, pots, record, start, row, end };
}
