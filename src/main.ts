import { choose, connectNano, connectProbe } from "./ble/link";
import { NanoClient } from "./ble/NanoClient";
import { Override, Supervisor } from "./control/Supervisor";
import { probe } from "./protocol/probe";
import { Cmd, celsius, fahrenheit, value } from "./protocol/nano";
import { simulator } from "./sim/devices";
import { plot } from "./chart";

import { panes } from "./panes";
import {
  guard,
  initial,
  next,
  slope,
  valid,
  type Setup,
  type Stage,
  type Point,
} from "./control/Controller";
const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;
const show = (id: string, t: string) => (el(id).textContent = t);
const mock = new URLSearchParams(location.search).get("mock") === "1";
const ui = panes(mock);
const field = ui.field;
const lines: string[] = [],
  pre = document.querySelector("pre")!;
let asyncCount = 0;
function log(channel: string, b = new Uint8Array() as Uint8Array) {
  if (channel === "ASYNC") asyncCount++;
  lines.push(
    new Date().toISOString() +
      " " +
      channel +
      " " +
      Array.from(b, (n) => n.toString(16).padStart(2, "0")).join(" "),
  );
  if (lines.length > 30000) lines.shift();
  if (pre.parentElement!.hasAttribute("open"))
    pre.textContent = lines.slice(-60).reverse().join("\n");
}
const sim = simulator(log);
const dialog = document.querySelector("dialog")!;
let audio: AudioContext | undefined, wake: WakeLockSentinel | undefined;
function warn(msg: string) {
  log(msg);
  show(
    "alarm",
    msg +
      " The bath may still be hot. Check the Nano and use its own controls.",
  );
  if (dialog.open) return;
  dialog.showModal();
  navigator.vibrate?.([400, 200, 400]);
  if (audio?.state === "running") {
    const beep = audio.createOscillator();
    beep.connect(audio.destination);
    beep.start();
    beep.stop(audio.currentTime + 0.8);
  }
}
let control: Supervisor | undefined,
  ready = false,
  busy = false,
  reading = false;
let water: number | undefined,
  core: number | undefined,
  actual: number | undefined;
let last = 0,
  longest = 0,
  since = 0,
  elapsed = 0,
  bathAt = 0,
  connected = false;
let stopping = false;
let f = true,
  target = 55;
const unit = () => (f ? "°F" : "°C");
const display = (c: number) => (f ? fahrenheit(c) : c);
const temp = (v?: number) => (v === undefined ? "—" : display(v).toFixed(1));
function edit() {
  input("target").value = temp(target);
  show("degrees", unit());
  for (const id of ["f", "c"])
    el(id).classList.toggle("on", f === (id === "f"));
}
function render() {
  for (const [id, v] of [
    ["water", water],
    ["core", core],
  ] as const)
    el(id).innerHTML = temp(v) + "<sup>" + unit() + "</sup>";
  show("read", actual === undefined ? "—" : temp(actual) + unit());
  show(
    "unit",
    control?.nano.unit == null ? "" : "· " + (control.nano.unit ? "°F" : "°C"),
  );
  show("state", since ? "Running" : ready ? "Idle" : "Standby");
  el("state").classList.toggle("live", !!since);
  const s = Math.floor((since ? Date.now() - since : elapsed) / 1000);
  show(
    "time",
    [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":"),
  );
  for (const id of ["apply", "start", "timer", "check"])
    input(id).disabled =
      !ready ||
      busy ||
      stopping ||
      !!control?.fault ||
      (id === "start" && !!since);
  for (const id of ["stop", "halt"]) input(id).disabled = !control;
  renderFlow();
  const gap = last ? (Date.now() - last) / 1000 : 0;
  show(
    "stats",
    "Probe gap " +
      gap.toFixed(1) +
      " s · Longest " +
      Math.max(longest, gap).toFixed(1) +
      " s · ASYNC packets " +
      asyncCount,
  );
}
async function lock() {
  if (!wake && !document.hidden && (since || job))
    try {
      wake = await navigator.wakeLock.request("screen");
      wake.onrelease = () => {
        wake = undefined;
      };
    } catch {
      show("info", "Keep the screen awake manually.");
    }
}
function running(on: boolean) {
  if (on && !since) {
    since = Date.now();
    void lock();
  }
  if (!on && since) {
    elapsed = Date.now() - since;
    since = 0;
    void wake?.release();
  }
  render();
}
function badge(isProbe: boolean, t: string) {
  const id = isProbe ? "ps" : "ns";
  show(id, t);
  el(id).classList.toggle("live", t === "Online");
}
function sample(b: Uint8Array) {
  log("PROBE", b);
  core = undefined;
  try {
    const p = probe(b),
      now = Date.now();
    if (last) longest = Math.max(longest, (now - last) / 1000);
    last = now;
    const plausible = valid(p.t[p.core], accepted, p.mode, p.prediction);
    observe(p);
    if (!p.mode && (!job || job.cal || plausible)) core = p.t[p.core];
    show(
      "sensor",
      p.low ? "Low battery" : p.mode ? "Mode " + p.mode : "· T" + (p.core + 1),
    );
    badge(true, p.mode ? "Check mode" : "Online");
  } catch {
    badge(true, "Invalid");
  }
  render();
}
async function stop() {
  const c = control;
  if (!c || stopping) return;
  const pending = job?.auto ? job.cfg : recover;
  endSession("Stopped");
  if (pending) persist(pending);
  stopping = true;
  render();
  try {
    await c.stop();
    if (control === c) {
      persist(null);
      running(false);
      show("info", "Stop acknowledged. Confirm on the cooker.");
    }
  } catch {
    warn("Stop unconfirmed.");
  } finally {
    stopping = false;
    render();
  }
}
async function fault(c: Supervisor) {
  if (c !== control || c.fault) return;
  c.fault = true;
  render();
  const stopping = stop();
  warn("Cooker fault. Stop requested.");
  await stopping;
}
async function poll() {
  const c = control;
  if (!c || reading || busy || stopping || restoring) return;
  reading = true;
  try {
    const n = c.nano;
    await n.units();
    const r = await n.readings();
    if (c !== control) return;
    if (r.fault) {
      void fault(c);
      return;
    }
    await n.units();
    const t = await n.target();
    if (c !== control || busy || stopping) return;
    if (actual !== undefined && Math.abs(t - actual) > 0.04) {
      override();
      show(
        "info",
        "Setpoint changed on the Nano. Review before applying a new target.",
      );
    }
    actual = t;
    water = r.water;
    bathAt = Date.now();
    if (r.motor !== undefined) {
      if (!r.motor && since && job?.auto) pauseFlow("Motor stopped", false);
      running(r.motor > 0);
    }
    ready = true;
    badge(false, "Online");
    if (recover && !busy) void restoreTarget();
  } catch (e) {
    if (c === control) {
      ready = false;
      badge(false, "Check");
      show("info", String(e));
      if (job?.auto) pauseFlow(String(e), true);
      else if (since) warn(String(e));
    }
  } finally {
    reading = false;
    render();
  }
}
async function connect(
  isProbe: boolean,
  known?: BluetoothDevice,
  delay = 1000,
) {
  const id = isProbe ? "probe" : "nano";
  input(id).disabled = true;
  badge(isProbe, "Pairing");
  let d = known,
    disconnected = false;
  function lost() {
    if (disconnected) return;
    disconnected = true;
    if (isProbe) {
      connected = false;
      core = undefined;
    } else {
      if (job) pauseFlow("Connection lost", false);
      control?.cancel();
      control = undefined;
      ready = false;
      water = actual = undefined;
      running(false);
      warn("Cooker disconnected. Retrying without restarting.");
    }
    input(id).disabled = true;
    badge(isProbe, "Retrying");
    render();
    setTimeout(
      () => void connect(isProbe, d, Math.min(30000, delay * 2)),
      delay,
    );
  }
  try {
    if (!mock) d ??= await choose(isProbe, input("all").checked);
    if (!isProbe && d) {
      if (recover && ui.get("device", "") !== d.id)
        throw Error("Reconnect the original Nano. No writes sent.");
      deviceId = d.id;
    }
    d?.addEventListener("gattserverdisconnected", lost, { once: true });
    if (isProbe) {
      if (d)
        await connectProbe(d, (b) => {
          if (!disconnected) sample(b);
        });
      else sample(sim.sample());
      if (disconnected) return;
      connected = true;
    } else {
      const ask = d
        ? await connectNano(d, log, (s) => {
            if (disconnected || !control) return;
            if (s.alerts & 496) {
              alerts = "Fault " + s.alerts;
              void fault(control);
              return;
            }
            if (s.alerts & 2048 && !(s.previous & 2048)) {
              control.cancel();
              control.nano.invalidate();
              if (job?.auto) pauseFlow("Unit change", true);
              ready = false;
              render();
            }
            if (s.alerts & 2 && !(s.previous & 2)) running(true);
            if (s.alerts & 8192 && job?.auto) pauseFlow("Timer expired", true);
            if (s.alerts & 8192)
              show("info", "Timer expired. Check cooker status.");
          })
        : sim.ask;
      if (disconnected) return;
      control = new Supervisor(new NanoClient(ask));
      await poll();
    }
    if (disconnected) return;
    show(id, "Disconnect");
    plot(f, water, core, actual);
    input(id).disabled = false;
    el(id).onclick = () => {
      if (!isProbe && (since || busy || stopping || job || restoring)) {
        warn("Stop the cooker before disconnecting.");
        return;
      }
      disconnected = true;
      if (d) {
        d.removeEventListener("gattserverdisconnected", lost);
        d.gatt?.disconnect();
      }
      if (isProbe) {
        connected = false;
        core = undefined;
        last = 0;
        show("sensor", "");
      } else {
        control?.cancel();
        control = undefined;
        ready = false;
        water = actual = undefined;
        running(false);
      }
      resetButton(isProbe);
      render();
    };
  } catch (e) {
    d?.removeEventListener("gattserverdisconnected", lost);
    d?.gatt?.disconnect();
    if (known) lost();
    else if (!disconnected) resetButton(isProbe);
    show("info", String(e));
  }
}
function resetButton(p: boolean) {
  const id = p ? "probe" : "nano";
  badge(p, "Offline");
  input(id).disabled = false;
  show(id, "Connect " + (p ? "probe" : "cooker"));
  el(id).onclick = () => void connect(p);
}
async function action(id: string) {
  const c = control;
  if (!c || busy || stopping || !ready) return;
  if (
    !mock &&
    (id === "start" || id === "apply") &&
    !confirm(
      (id === "start" ? "Start a plain-water test at " : "Set the Nano to ") +
        temp(target) +
        unit() +
        "? Stay with the cooker. Closing the page will not stop it.",
    )
  )
    return;
  busy = true;
  render();
  try {
    if (id === "timer" || id === "check") {
      const minutes = input("minutes").valueAsNumber;
      if (id === "timer") {
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 90)
          throw Error("Choose 1–90 minutes");
        await c.nano.ask(Cmd.Timer, minutes);
      }
      show("remaining", value(await c.nano.ask(Cmd.Minutes)) + " min reported");
    } else {
      if (!mock && window.AudioContext) {
        audio ??= new AudioContext();
        void audio.resume();
      }
      const t = await c.apply(target, id === "start");
      if (c === control && !stopping) {
        actual = t;
        if (id === "start") running(true);
        show("info", "Nano reported " + temp(t) + unit());
      }
    }
  } catch (e) {
    warn(String(e));
  } finally {
    busy = false;
    render();
  }
}
for (const id of ["apply", "start", "timer", "check"])
  el(id).onclick = () => void action(id);
el("halt").onclick = el("stop").onclick = () => void stop();
el("dismiss").onclick = () => dialog.close();
for (const id of ["f", "c"])
  el(id).onclick = () => {
    f = id === "f";
    edit();
    render();
    plot(f);
  };
input("target").oninput = () => {
  const v = input("target").valueAsNumber;
  target = f ? celsius(v) : v;
};
for (const id of ["plus", "minus"])
  el(id).onclick = () => {
    target = Math.min(
      celsius(180),
      Math.max(
        0,
        (Number.isFinite(target) ? target : 55) +
          (id === "plus" ? 1 : -1) * (f ? 1 / 1.8 : 0.5),
      ),
    );
    edit();
  };
el("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    show("copy", "Copied");
  } catch {
    show("copy", "Use Save log");
  }
};
el("save").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([lines.join("\n")], { type: "text/plain" }),
  );
  a.download = "sous-speed.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
pre.parentElement!.addEventListener("toggle", () => log("Diagnostics"));
document.onvisibilitychange = () => {
  if (document.hidden) {
    control?.cancel();
    if (job?.auto) pauseFlow("Page hidden", true);
  } else void lock();
};
window.onbeforeunload = (e) => {
  if (!mock && (since || busy || stopping || job)) e.preventDefault();
};
window.onresize = el("range").onchange = () => plot(f);
show("mode", mock ? "Exit simulation" : "Try simulation");
(el("mode") as HTMLAnchorElement).href = mock ? "./" : "?mock=1";
show(
  "note",
  mock
    ? "Simulation · No Bluetooth commands are sent."
    : "Close the Anova app before connecting. Use plain water only.",
);
type Job = {
  cfg: Setup;
  auto: boolean;
  stage: Stage;
  set: number;
  start: number;
  lastWrite: number;
  lastStep: number;
  points: Point[];
  cal: string;
  rate: number;
};
let job: Job | undefined;
let recover = ui.get<Setup | null>("pending", null);
let latest: ReturnType<typeof probe> | undefined,
  accepted: number | undefined,
  validAt = 0;
let deviceId = "",
  resumeTarget = ui.get<number | null>("resumeTarget", null);
let sent: number | undefined,
  alerts = "",
  coolPoints: Point[] = [],
  lastLogged = 0,
  linkedAt = 0,
  shadowAt = 0;
let pauseReason = ui.get("paused", "");
function persist(cfg: Setup | null) {
  recover = cfg;
  ui.save("pending", cfg);
}
function observe(p: ReturnType<typeof probe>) {
  latest = p;
  const v = p.t[p.core];
  if (job && !job.cal && Date.now() - validAt >= 30000)
    pauseFlow("No valid probe reading for 30 seconds", true);
  if (valid(v, accepted, p.mode, p.prediction)) {
    accepted = v;
    validAt = Date.now();
  } else if (!job && Date.now() - validAt > 30000) accepted = undefined;
}
function logRow(state: string) {
  const t = latest && Date.now() - last < 10000 ? latest : undefined;
  ui.row([
    ...(t?.t ?? Array(8).fill("")),
    t ? t.core + 1 : "",
    water,
    sent,
    actual,
    state,
    alerts,
    job?.set,
  ]);
  sent = undefined;
  alerts = "";
}
function endSession(reason: string) {
  if (job) {
    if (
      !job.auto &&
      !job.cal &&
      shadowAt &&
      Date.now() - shadowAt >= 120000 &&
      job.stage === "Hold"
    )
      ui.save("shadow", field("pot").value);
    logRow(reason);
    ui.end();
    if (!since) void wake?.release();
  }
  job = undefined;
  shadowAt = 0;
  coolPoints = [];
  persist(null);
  pauseReason = "";
  ui.save("paused", "");
  ui.save("active", null);
  show("eta", "—");
  show("guide", reason);
  renderFlow();
}
function override() {
  if (job?.auto) {
    pauseFlow(
      "Nano setpoint changed manually. Confirm before continuing.",
      false,
    );
    persist(null);
    ui.save("active", null);
  }
}
function pauseFlow(reason: string, lower: boolean) {
  const j = job;
  if (!j) return;
  control?.cancel();
  alerts = reason.replaceAll(",", " ");
  logRow("Paused");
  ui.end();
  if (!since) void wake?.release();
  job = undefined;
  shadowAt = 0;
  pauseReason = reason;
  ui.save("paused", reason);
  if (j.auto) {
    target = j.cfg.target;
    edit();
    persist(j.cfg);
    if (lower) void restoreTarget();
  }
  renderFlow();
  warn(reason);
}
let restoring = false;
async function restoreTarget() {
  const cfg = recover,
    c = control;
  if (!cfg || !c || restoring || stopping || c.fault) return;
  restoring = true;
  try {
    const t = await c.apply(cfg.target, false, cfg, true);
    if (control === c && recover === cfg) {
      actual = t;
      persist(null);
      ui.save("active", null);
      show("info", "Final target restored. Check the Nano.");
    }
  } catch (e) {
    if (recover) warn("Target restoration unconfirmed. " + String(e));
  } finally {
    restoring = false;
    render();
  }
}
function config(): Setup {
  const name = field("pot").value;
  return {
    target,
    boost: field("boost").valueAsNumber,
    cooling: Object.hasOwn(ui.pots, name) ? ui.pots[name] : 0.3,
  };
}
function eligible() {
  return (
    mock ||
    (ui.complete() &&
      !!field("pot").value &&
      ui.get("shadow", "") === field("pot").value &&
      field("review").checked)
  );
}
function renderFlow() {
  const j = job,
    cfg = j?.cfg ?? config(),
    pot = field("pot").value;
  const auto = field("method").value === "Automatic";
  const blocked = busy || stopping || restoring || !!recover;
  const good = ready && !!control && !control.fault && !blocked;
  const fresh =
    connected && Date.now() - validAt < 10000 && accepted !== undefined;
  const configured =
    cfg.target >= 0 &&
    cfg.target <= celsius(180) &&
    cfg.boost >= 0 &&
    cfg.boost <= 25 &&
    field("litres").valueAsNumber >= 5 &&
    field("litres").valueAsNumber <= 12;
  const reason = !configured
    ? "Check target, boost (0–25°F) and volume (5–12 L)."
    : auto && !eligible()
      ? "Complete hardware checks and notes, calibrate this pot, then review a shadow run through Hold (minimum two minutes)."
      : !good
        ? "Connect the Nano and wait for a verified reading."
        : !fresh
          ? "Connect and insert the probe. Waiting for a valid normal reading."
          : auto && since
            ? "Stop the current run before starting automatic control."
            : "";
  show(
    "limits",
    (pot ? cfg.cooling.toFixed(2) + " °F/min" : "Slow cooling assumed") +
      " · Initial setpoint " +
      temp(initial(cfg)) +
      unit() +
      ". " +
      (!j ? reason : ""),
  );
  show("phase", j?.stage ?? (pauseReason ? "Paused" : "Idle"));
  show("suggest", j ? temp(j.set) + unit() : "—");
  show("begin", auto ? "Start automatic" : "Start shadow");
  field("begin").disabled = !!reason;
  field("begin").hidden = !!j;
  field("dial").hidden = !mock || !j || !!j.cal;
  field("dial").disabled = blocked;
  field("insert").hidden = !j || !!j.cal || j.stage !== "Preheat";
  field("insert").disabled =
    !fresh || !good || water === undefined || water < (j?.set ?? 0) - 0.4;
  field("finish").hidden = !j || !!j.cal;
  show(
    "finish",
    j?.auto
      ? "End session and stop"
      : "End shadow · Nano stays under manual control",
  );
  for (const id of [
    "method",
    "pot",
    "litres",
    "boost",
    "name",
    "minus",
    "plus",
    "target",
  ])
    field(id).disabled = !!j || blocked;
  if (j || blocked)
    for (const id of ["apply", "start", "timer"]) field(id).disabled = true;
  show(
    "reviewHint",
    ui.get("shadow", "") === pot && pot
      ? "Review this pot’s shadow CSV under Logs and compare it with the model."
      : "To enable review, select a calibrated pot in Cook and finish a shadow run through Hold with at least two minutes of tracking.",
  );
  field("heat").hidden = !!j?.cal;
  field("heat").disabled =
    !good ||
    !!j ||
    !!since ||
    !field("name").value.trim() ||
    (!mock && !ui.complete());
  field("abort").hidden = !j?.cal;
  field("cool").hidden = !j?.cal || j.stage !== "Preheat";
  field("cool").disabled =
    !good || water === undefined || water < celsius(144.5);
  field("review").disabled =
    !ui.complete() || !pot || ui.get("shadow", "") !== pot;
  if (!j?.cal)
    show(
      "fit",
      !mock && !ui.complete()
        ? "Complete the checks and enter test notes to enable heating."
        : !field("name").value.trim()
          ? "Enter a name and connect an idle Nano."
          : field("fit").textContent?.startsWith("Saved")
            ? field("fit").textContent!
            : "Ready when the cooker is connected and idle.",
    );
  if (!linkedAt && connected && ready) linkedAt = Date.now();
  if (!connected || !ready) linkedAt = 0;
  show(
    "metrics",
    "Together " +
      (linkedAt ? Math.floor((Date.now() - linkedAt) / 60000) : 0) +
      " min · Longest gap " +
      Math.max(longest, last ? (Date.now() - last) / 1000 : 0).toFixed(1) +
      " s · ASYNC packets " +
      asyncCount,
  );
  field("resume").hidden = !pauseReason && !recover;
  show(
    "resume",
    (pauseReason || "Interrupted session") +
      (recover
        ? " · Reconnect the same Nano to restore " +
          temp(recover.target) +
          unit() +
          ". Check its physical controls."
        : " · Control paused. Check the cooker. Resume at target only, or stop to reset."),
  );
  field("resumeButton").hidden =
    !pauseReason ||
    !!recover ||
    resumeTarget === null ||
    !eligible() ||
    deviceId !== ui.get("device", "");
  field("resumeButton").disabled = !good || !fresh;
  if (j && !j.cal) {
    let guide =
      j.stage === "Preheat"
        ? field("insert").disabled
          ? "Preheating. Wait for bath and probe."
          : "Bath ready. Add food and confirm below."
        : j.stage === "Hold"
          ? "Holding final setpoint. Monitor the core."
          : "Tracking core temperature.";
    show(
      "dial",
      j.auto ? "Simulate knob override" : "Set simulated Nano to suggestion",
    );
    if (!j.auto) guide = "Shadow only. Set the Nano manually. " + guide;
    if (water !== undefined && water > j.set + 0.6 && j.stage !== "Preheat")
      guide +=
        " Add ice gradually, about " +
        Math.round(
          (1000 * field("litres").valueAsNumber * (water - j.set)) /
            (80 + j.set),
        ) +
        " g total. Watch the water level.";
    show("guide", guide);
  }
}
async function write(j: Job, start = false) {
  const c = control;
  if (!c || j !== job || busy || stopping) return;
  busy = true;
  render();
  try {
    j.lastWrite = Date.now();
    sent = j.set;
    const t = await c.apply(
      j.set,
      start,
      j.cfg,
      false,
      start ? undefined : actual,
    );
    if (job !== j || control !== c) return;
    actual = t;
    if (start) running(true);
    logRow(j.stage);
  } catch (e) {
    if (j === job) {
      if (e instanceof Override) override();
      else pauseFlow(String(e), true);
    }
  } finally {
    busy = false;
    render();
  }
}
function begin(cal = "", resume = false) {
  if (job || recover || !control || busy || stopping || restoring || !ready)
    return;
  const auto = !!cal || resume || field("method").value === "Automatic";
  if (!cal && auto && !eligible()) return;
  if (cal && cal in Object.prototype) {
    show("fit", "Choose another pot name");
    return;
  }
  const cfg = cal
    ? { target: celsius(130), boost: 15, cooling: 0.3 }
    : config();
  const set = resume ? cfg.target : cal ? celsius(145) : initial(cfg);
  if (
    !mock &&
    auto &&
    !confirm(
      (resume
        ? "Resume at final target only"
        : cal
          ? "Start supervised plain-water calibration"
          : "Start automatic feedback control") +
        "? Initial " +
        temp(set) +
        unit() +
        ", final " +
        temp(cfg.target) +
        unit() +
        ". Stay nearby. If the page closes, the Nano may keep heating.",
    )
  )
    return;
  if (!cal && (Date.now() - validAt >= 10000 || !connected)) return;
  if (window.AudioContext) {
    audio ??= new AudioContext();
    void audio.resume();
  }
  pauseReason = "";
  ui.save("paused", "");
  const j: Job = {
    auto,
    cfg,
    set,
    start: Date.now(),
    lastWrite: 0,
    lastStep: 0,
    stage: resume ? "Hold" : "Preheat",
    cal,
    points: [],
    rate: 0,
  };
  job = j;
  coolPoints = [];
  shadowAt = 0;
  if (auto) {
    ui.save("active", cfg);
    ui.save("device", deviceId);
    ui.save("resumeTarget", cfg.target);
    resumeTarget = cfg.target;
  }
  ui.start(
    cal
      ? "Calibration · " + cal
      : (auto ? "Automatic" : "Shadow") + " · " + temp(cfg.target) + unit(),
  );
  if (cal)
    show(
      "fit",
      "Heating to 145°F. When ready, tap Lower to start measurement.",
    );
  if (auto) void write(j, !since);
  else {
    logRow(j.stage);
    void lock();
  }
  render();
}
function tick() {
  const j = job;
  if (!j) return;
  const now = Date.now();
  if (now - lastLogged >= 5000) {
    lastLogged = now;
    logRow(j.stage);
  }
  const issue = guard(
    j.cal ? 0 : (now - validAt) / 1000,
    j.stage === "Hold" ? 0 : (now - j.start) / 1000,
    document.hidden,
  );
  if (issue || now - bathAt > 15000) {
    pauseFlow(issue || "Bath readings stale", true);
    return;
  }
  if (j.cal) {
    if (
      j.stage === "Hold" &&
      water !== undefined &&
      !busy &&
      coolPoints.at(-1)?.[0] !== bathAt / 1000
    ) {
      coolPoints.push([bathAt / 1000, water]);
      const rate = -slope(coolPoints) * 108;
      show(
        "fit",
        "Cooling · " +
          temp(water) +
          unit() +
          " · " +
          coolPoints.length +
          " samples · " +
          rate.toFixed(2) +
          " °F/min",
      );
      if (water <= celsius(131)) {
        if (coolPoints.length >= 8 && rate > 0 && Number.isFinite(rate)) {
          ui.record(j.cal, rate);
          show("fit", "Saved " + rate.toFixed(2) + " °F/min for " + j.cal);
        } else warn("Insufficient cooldown measurements. Repeat the test.");
        void stop();
      }
    }
    return;
  }
  if (
    j.stage === "Preheat" ||
    now - j.lastStep < 10000 ||
    busy ||
    reading ||
    accepted === undefined ||
    now - validAt > 10000
  )
    return;
  j.lastStep = now;
  j.points.push([now / 1000, accepted]);
  j.points = j.points.filter((p) => p[0] >= now / 1000 - 120);
  j.rate = slope(j.points);
  show(
    "eta",
    j.points.length >= 4 && j.rate > 0.0001 && accepted < j.cfg.target
      ? "~" + Math.ceil((j.cfg.target - accepted) / j.rate / 60) + " min"
      : "—",
  );
  const step = next(j.cfg, j.stage, j.set, accepted, j.rate);
  const change =
    j.set - step.set >= 0.5 / 1.8 ||
    (step.stage === "Hold" && j.set !== j.cfg.target);
  if (change && j.auto && now - j.lastWrite < 10000) return;
  j.stage = step.stage;
  if (change) {
    j.set = step.set;
    if (j.auto) void write(j);
  }
  renderFlow();
}
function setupFlow() {
  field("resume").insertAdjacentHTML(
    "afterend",
    '<button id="resumeButton" hidden>Resume at target</button>',
  );
  const prior = ui.get<Setup | null>("active", null);
  if (prior) {
    target = prior.target;
    persist(prior);
    pauseReason = "Interrupted session";
    field("method").value = "Automatic";
    ui.tab("cook");
  }
  field("resumeButton").onclick = () => {
    if (resumeTarget !== null) {
      target = resumeTarget;
      edit();
      field("method").value = "Automatic";
      begin("", true);
    }
  };
  field("dial").onclick = () => {
    if (mock && job) {
      sim.dial(job.auto ? job.cfg.target - 1 : job.set);
      void poll();
    }
  };
  field("begin").onclick = () => begin();
  field("heat").onclick = () => begin(field("name").value.trim());
  field("cool").onclick = () => {
    if (job?.cal) {
      job.stage = "Hold";
      job.set = job.cfg.target;
      void write(job);
    }
  };
  field("abort").onclick = () => void stop();
  field("finish").onclick = () =>
    job?.auto ? void stop() : endSession("Shadow ended");
  field("insert").onclick = () => {
    if (job) {
      job.stage = "Boost";
      shadowAt = Date.now();
      tick();
    }
  };
  document.addEventListener("input", renderFlow);
  document.addEventListener("change", renderFlow);
}

setupFlow();
resetButton(true);
resetButton(false);
edit();
if (mock) {
  void connect(false);
  void connect(true);
}
if (import.meta.env.PROD && "serviceWorker" in navigator)
  void navigator.serviceWorker.register("./sw.js");
render();
plot(f);
setInterval(() => {
  if (mock) {
    sim.advance();
    if (connected) sample(sim.sample());
  }
  if (connected && last && Date.now() - last > 10000) {
    core = undefined;
    badge(true, "Stale");
  }
  if (ready && Date.now() - bathAt > 15000) {
    ready = false;
    water = undefined;
    badge(false, "Stale");
  }
  render();
  plot(f, water, core, actual);
}, 1000);
setInterval(tick, 1000);
setInterval(() => void poll(), mock ? 1000 : 5000);
