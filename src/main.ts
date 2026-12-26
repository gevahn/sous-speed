import {
  choose,
  BluetoothTimeout,
  type ProbeAttempt,
  connectNano,
  connectProbe,
  SensorReadCancelled,
} from "./ble/link";
import { NanoClient } from "./ble/NanoClient";
import { Override, Supervisor } from "./control/Supervisor";
import { CoreTracker, coreIndex, coldest } from "./control/core";
import { probe } from "./protocol/probe";
import { Cmd, nanoFaults, value } from "./protocol/nano";
import { celsius, fahrenheit, temperature } from "./temperature";
import { measuredBath } from "./sim/measuredBath";
import { simulator } from "./sim/devices";
import { curve, coolingAt } from "./control/cooling";
import {
  cap,
  evenLimit,
  eta,
  waterReminder,
  type Phase,
} from "./control/Planner";
import { session, update, type Feedback } from "./control/feedback";
import { plot, trajectory } from "./chart";

import { hardware, type BenchKind } from "./hardware";
import { testCooker } from "./bench";
import { panes } from "./panes";
import { foodControls } from "./food";
import { guard, slope, type Setup, type Point } from "./control/Controller";
const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;
const show = (id: string, t: string) => (el(id).textContent = t);
const build = import.meta.env.VITE_BUILD_NUMBER;
const version = build ? `v${build}` : "dev";
show("version", version);
const mock = new URLSearchParams(location.search).get("mock") === "1";
const ui = panes(mock);
let redrawComparison: (() => void) | undefined;
const field = ui.field;
const lines: string[] = [`Sous Speed ${version}`],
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
  guide.frame(channel, lines.at(-1)!);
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
let f = ui.get<string>("displayUnit", "F") !== "C",
  target = 55;
let scale = temperature(f ? "F" : "C");
const unit = () => scale.symbol;
const temp = (v?: number) =>
  v === undefined ? "—" : scale.fromC(v).toFixed(1);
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
  show("unit", control?.nano.unit == null ? "" : "· " + unit());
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
  if (!wake && !document.hidden && (since || job || guide.keepAwake()))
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
    const p = probe(b, job?.locked),
      now = Date.now();
    if (last) longest = Math.max(longest, (now - last) / 1000);
    last = now;
    const usable = observe(p, now);
    if (!p.mode && (!job || job.cal || usable)) core = p.t[p.core];
    show(
      "sensor",
      !usable
        ? tracker.reason
        : p.low
          ? "Low battery"
          : (job?.locked === undefined ? "· T" : "Locked T") + (p.core + 1),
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
  bench?.abort();
  const wasCalibrating = !!job?.cal;
  const pending = job ? job.cfg : recover;
  endSession("Stopped");
  if (pending) persist(pending);
  stopping = true;
  render();
  try {
    await c.stop();
    if (control === c) {
      persist(null);
      running(false);
      if (wasCalibrating)
        cooldownResult =
          (cooldownResult || "Calibration cancelled.") +
          " Stop acknowledged. Check the Nano.";
      show("info", "Stop acknowledged. Confirm on the cooker.");
    }
  } catch {
    if (wasCalibrating) cooldownResult += " Stop unconfirmed. Check the Nano.";
    warn("Stop unconfirmed.");
  } finally {
    stopping = false;
    render();
  }
}
async function fault(c: Supervisor, reason = "water level or leak sensor") {
  if (c !== control || c.fault) return;
  c.fault = true;
  render();
  const stopping = stop();
  warn("Nano fault · " + reason + ". Stop requested.");
  await stopping;
}
function progress(p: boolean, msg: string) {
  const name = p ? "Probe" : "Nano";
  show(p ? "pProgress" : "nProgress", msg ? name + " · " + msg : "");
  if (msg) log(name + " " + msg);
}
el("diagLink").onclick = () => {
  const panel = pre.closest("details")!;
  panel.open = true;
  panel.scrollIntoView({ block: "start" });
};
async function poll() {
  const c = control;
  if (!c || reading || busy || stopping || restoring) return;
  reading = true;
  let step = "units";
  try {
    const n = c.nano;
    await n.units();
    step = "sensors";
    const r = await n.readings();
    if (c !== control) return;
    if (r.fault) {
      void fault(c);
      return;
    }
    // Sensor samples carry their own unit. Keep them visible if setpoint readback fails.
    water = r.water;
    bathAt = Date.now();
    field("scaleCard").hidden = !n.needsScale;
    field("scaleReset").hidden = r.rawDegrees === undefined || n.needsScale;
    if (n.needsScale && r.rawDegrees !== undefined) {
      ready = false;
      badge(false, "Verify");
      const raw = r.rawDegrees;
      field("scaleC").hidden = raw > 100;
      field("scaleF").hidden = raw < 32 || raw > 212;
      show("scaleF", raw.toFixed(1) + "°F");
      show("scaleC", fahrenheit(raw).toFixed(1) + "°F");
    }
    log(
      "Nano water " +
        r.water.toFixed(2) +
        " C" +
        (n.needsScale ? " (unconfirmed)" : "") +
        " motor " +
        (r.motor ?? "unknown"),
    );
    render();
    step = "setpoint";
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

    motor = r.motor;
    if (r.motor !== undefined) {
      if (!r.motor && since && job) pauseFlow("Motor stopped", false);
      running(r.motor > 0);
    }
    if (n.needsScale) {
      progress(false, "Confirm the water reading above.");
      return;
    }
    ready = true;
    badge(false, "Online");
    progress(false, "");
    if (recover && !busy) void restoreTarget();
  } catch (e) {
    if (c === control && !(e instanceof SensorReadCancelled)) {
      ready = false;
      actual = undefined;
      badge(false, "Check");
      progress(false, step + " · " + String(e));
      show("info", String(e));
      if (job) pauseFlow(String(e), true);
      else if (since) warn(String(e));
    }
  } finally {
    reading = false;
    render();
  }
}
let lastProbeFrame: Uint8Array | undefined;
async function connect(
  isProbe: boolean,
  known?: BluetoothDevice,
  delay = 1000,
  confirmedScale?: NanoClient["bathScale"],
  attempt: ProbeAttempt = isProbe && input("notifyProbe").checked
    ? "notify"
    : "direct",
) {
  const id = isProbe ? "probe" : "nano";
  input(id).disabled = true;
  badge(isProbe, "Pairing");
  progress(isProbe, known ? "Reconnecting" : "Select device");
  if (isProbe) {
    log("Probe connection mode · " + attempt);
    if (!known) input("notifyProbe").checked = false;
  }
  let d = known,
    disconnected = false;
  const stage = (s: string) => {
    if (!disconnected) progress(isProbe, s);
  };
  function lost() {
    if (disconnected) return;
    guide.interrupt("Disconnected.");
    if (!isProbe) {
      clearScale();
      bench?.abort();
      motor = undefined;
      show("remaining", "");
    }
    disconnected = true;
    if (isProbe) {
      connected = false;
      latest = undefined;
      core = undefined;
    } else {
      if (control) confirmedScale = control.nano.bathScale;
      if (job) pauseFlow("Connection lost", false);
      control?.cancel();
      control = undefined;
      ready = false;
      water = actual = undefined;
      running(false);
      warn(
        bench
          ? "Hardware test disconnected. Stop unconfirmed. Check the Nano controls."
          : "Cooker disconnected. Retrying without restarting.",
      );
    }
    input(id).disabled = true;
    badge(isProbe, "Retrying");
    progress(isProbe, "Disconnected · retrying");
    render();
    setTimeout(
      () =>
        void connect(
          isProbe,
          d,
          Math.min(30000, delay * 2),
          confirmedScale,
          attempt === "notify" ? "notify" : "direct",
        ),
      delay,
    );
  }
  try {
    if (!mock) d ??= await choose(isProbe, input("all").checked);
    if (isProbe && d) {
      if (job?.locked !== undefined && probeId !== d.id)
        throw Error("Reconnect the original probe to keep the locked core.");
      if (probeId !== d.id) {
        lastProbeFrame = undefined;
        tracker = new CoreTracker();
      }
      probeId = d.id;
    }
    if (!isProbe && d) {
      if (recover && ui.get("device", "") !== d.id)
        throw Error("Reconnect the original Nano. No writes sent.");
      deviceId = d.id;
    }
    d?.addEventListener("gattserverdisconnected", lost, { once: true });
    if (isProbe) {
      if (d)
        await connectProbe(
          d,
          (b) => {
            if (disconnected) return;
            if (b.length >= 30) {
              // A new GATT connection can return the previous measurement.
              if (
                lastProbeFrame?.length === b.length &&
                lastProbeFrame.every((v, i) => v === b[i])
              ) {
                badge(true, "Stale");
                log(
                  "Probe duplicate after reconnect · waiting for a new measurement",
                );
                return;
              }
              lastProbeFrame = b.slice();
            }
            sample(b);
          },
          stage,
          lost,
          attempt,
        );
      else sample(sim.sample());
      if (disconnected) return;
      connected = true;
      progress(true, "");
    } else {
      const ask = d
        ? await connectNano(
            d,
            log,
            (s) => {
              if (disconnected || !control) return;

              const reason = nanoFaults(s.alerts);
              const raised = s.alerts & ~s.previous;
              control.nano.observeTimer(raised);
              log(
                "Nano flags " +
                  s.previous +
                  " → " +
                  s.alerts +
                  (raised & 4 ? " · target reached" : "") +
                  (raised & 512 ? " · timer started" : "") +
                  (raised & 8192 ? " · timer expired" : "") +
                  (reason ? " · " + reason : ""),
              );
              if (reason) {
                alerts = "Fault " + s.alerts;
                void fault(control, reason);
                return;
              }
              if (s.alerts & 2048 && !(s.previous & 2048)) {
                control.cancel();
                control.nano.invalidate();
                if (job) pauseFlow("Unit change", true);
                ready = false;
                render();
              }
              if (s.alerts & 2 && !(s.previous & 2)) running(true);
              // A previous timer can remain flagged when Start changes other bits.
              if (s.alerts & 8192 && !(raised & 8192))
                log("Nano timer expiry unchanged from previous status");
              if (raised & 8192 && job) {
                if (job.cal) {
                  cooldownResult =
                    "Nano timer expired. Clear the timer on the cooker before retrying.";
                  void stop();
                  warn("Nano timer expired. Stop requested.");
                } else pauseFlow("Timer expired", true);
              }
              if (raised & 512)
                show("remaining", "Countdown started on the Nano.");
              if (raised & 8192) {
                show("remaining", "Nano reported timer expiry.");
                show("info", "Timer expired. Check cooker status.");
              }
            },
            stage,
          )
        : sim.ask;
      if (disconnected) return;
      stage("Reading units and bath");
      const key = d?.id ? "bathScale1:" + d.id : null;
      const nano = new NanoClient(ask, () => {
        if (key && !disconnected) ui.save(key, null);
      });
      const saved = confirmedScale ?? (key ? ui.get<unknown>(key, null) : null);
      if (saved === "F" || saved === "C") {
        nano.bathScale = saved;
        log(
          "Nano · rechecking units and sensor format for saved water scale " +
            saved,
        );
      }
      control = new Supervisor(nano);
      await poll();
    }
    if (disconnected) return;
    if (mock && !isProbe) field("loss").onclick = lost;
    log((isProbe ? "Probe" : "Nano") + " link established");
    show(id, "Disconnect");
    plot(f, water, core, actual);
    input(id).disabled = false;
    el(id).onclick = () => {
      if (!isProbe && (since || busy || stopping || job || restoring)) {
        warn("Stop the cooker before disconnecting.");
        return;
      }
      guide.interrupt("Disconnected.");
      disconnected = true;
      if (d) {
        d.removeEventListener("gattserverdisconnected", lost);
        d.gatt?.disconnect();
      }
      if (isProbe) {
        connected = false;
        latest = undefined;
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
    if (disconnected) return;
    d?.removeEventListener("gattserverdisconnected", lost);
    d?.gatt?.disconnect();
    const readTimeout =
      isProbe &&
      e instanceof BluetoothTimeout &&
      e.stage === "Probe status read";
    if (readTimeout && d && attempt !== "notify") {
      // Web Bluetooth cannot cancel an outstanding read. Start over on a
      // fresh connection to the selected probe, without reopening the picker.
      disconnected = true;
      badge(true, "Retrying");
      const next = known ? "notify" : "retry";
      progress(
        true,
        next === "notify"
          ? "Direct reads timed out · trying notifications"
          : "Status read timed out · reconnecting for a longer read",
      );
      setTimeout(
        () => void connect(true, d, 1000, undefined, next),
        next === "retry" ? 2000 : 1000,
      );
      return;
    }
    const retrying = known && attempt === "direct" && !readTimeout;
    if (retrying) lost();
    else if (!disconnected) {
      disconnected = true;
      resetButton(isProbe);
    }
    progress(
      isProbe,
      attempt === "notify"
        ? "Probe notifications failed · " +
            String(e) +
            ". Move the phone close to the probe, close other thermometer apps and tap Connect."
        : String(e) + (retrying ? " · retrying" : " · tap Connect to retry"),
    );
    show("info", String(e));
  }
}
function clearScale() {
  field("scaleCard").hidden = true;
  field("scaleReset").hidden = true;
}
for (const option of ["F", "C"] as const)
  field("scale" + option).onclick = () => {
    const c = control;
    if (
      !c ||
      !c.nano.needsScale ||
      water === undefined ||
      Date.now() - bathAt > 10000
    )
      return;
    c.nano.bathScale = option;
    if (deviceId) ui.save("bathScale1:" + deviceId, option);
    ready = false;
    clearScale();
    log("Water sensor scale confirmed " + option);
    void poll();
  };
field("scaleReset").onclick = () => {
  if (!control || busy || job || stopping || restoring || recover) return;
  control.nano.clearBathScale();
  control.nano.needsScale = true;
  ready = false;
  clearScale();
  render();
  void poll();
};
function resetButton(p: boolean) {
  if (!p) {
    clearScale();
    show("remaining", "");
  }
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
      const wholeMinutes = value(await c.nano.ask(Cmd.Minutes));
      if (c === control)
        show(
          "remaining",
          wholeMinutes === 0
            ? "Under 1 minute or no active timer. Check the Nano for seconds."
            : wholeMinutes + " whole min reported. Check the Nano for seconds.",
        );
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
    scale = temperature(f ? "F" : "C");
    ui.save("displayUnit", scale.unit);
    ui.setScale(scale);
    redrawComparison?.();
    edit();
    render();
    plot(f);
  };
input("target").oninput = () => {
  const v = input("target").valueAsNumber;
  target = scale.toC(v);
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
    renderFlow();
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
    guide.interrupt("Page hidden.");
    if (bench || job?.cal) {
      log("App Stop requested · page hidden");
      void stop();
    }
    control?.cancel();
    if (job) pauseFlow("Page hidden", true);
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
    : "Close the Anova app before connecting. Stay nearby during a cook.",
);
type Job = {
  cfg: Setup;
  stage: Phase;
  feedback: Feedback;
  notice: string;
  set: number;
  start: number;
  lastWrite: number;
  lastStep: number;
  locked?: number;
  preferred?: number;

  cal: string;
};
let job: Job | undefined;
let recover = ui.get<Setup | null>("pending", null);
let latest: ReturnType<typeof probe> | undefined;
let tracker = new CoreTracker();
let deviceId = "",
  resumeTarget = ui.get<number | null>("resumeTarget", null);
let sent: number | undefined,
  alerts = "",
  coolPoints: Point[] = [],
  lastLogged = 0,
  trackingAt = 0;
let pauseReason = ui.get("paused", "");
function persist(cfg: Setup | null) {
  recover = cfg;
  ui.save("pending", cfg);
}
function observe(p: ReturnType<typeof probe>, now: number) {
  latest = p;
  if (job && !job.cal && now - tracker.at >= 30000)
    pauseFlow("No valid probe reading for 30 seconds", true);
  const prior = tracker.reason;
  const usable = tracker.read(p.t[p.core], p.mode, p.prediction, now);
  if (job?.locked !== undefined && p.core < 0)
    tracker.reason =
      "Locked T" + (job.locked + 1) + " unavailable. Check placement.";
  if (tracker.reason && tracker.reason !== prior) log(tracker.reason);
  if (
    usable &&
    tracker.reacquired &&
    job &&
    !job.cal &&
    job.stage !== "Preheat"
  ) {
    const j = job;
    j.feedback = session();
    trackingAt = now;
    if (j.stage !== "Hold")
      pauseFlow(
        "Core shifted. Check placement before resuming at target.",
        true,
      );
    else {
      j.notice = "Core reacquired. Holding target. Check probe placement.";
      logRow("Core reacquired");
    }
  }
  return usable;
}
function logRow(state: string) {
  const t = latest && Date.now() - last < 10000 ? latest : undefined;
  ui.row([
    ...(t?.t ?? Array(8).fill("")),
    t && t.core >= 0 ? t.core + 1 : "",
    water,
    sent,
    actual,
    state,
    alerts,
    job?.set,
    t?.estimatedCore,
    job?.feedback.fit?.center,
    job?.feedback.fit?.good ? job.feedback.fit.tau : undefined,
    job?.feedback.fit?.rmse,
    job?.feedback.fit?.uncertainty,
    job?.feedback.fit?.good ? job.feedback.fit.depth(6.35) : undefined,
    t?.secondsRemaining,
    job?.cfg.cut,
    job?.cfg.diffusivity,
    job?.cfg.boost,
    job?.cal ? "Calibration" : "Automatic",
    t && t.reportedCore <= 5 ? t.reportedCore + 1 : "",
    t?.meatCount,
    t?.mode,
    t?.prediction,
    t ? tracker.reason : "No fresh packet",
    job?.feedback.fit?.source,
    job?.feedback.fit?.good,
    job?.locked === undefined ? "" : job.locked + 1,
  ]);
  sent = undefined;
  alerts = "";
}
function endSession(reason: string) {
  trajectory([]);
  if (job) {
    logRow(reason);
    ui.end();
    if (!since) void wake?.release();
  }
  job = undefined;
  trackingAt = 0;
  coolPoints = [];
  persist(null);
  pauseReason = "";
  ui.save("paused", "");
  ui.save("resumeFood", null);
  ui.save("coreLock", null);
  ui.save("active", null);
  show("eta", "—");
  show("guide", reason);
  renderFlow();
}
function override() {
  if (job) {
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
  trajectory([]);
  alerts = reason.replaceAll(",", " ");
  logRow("Paused");
  ui.end();
  if (!since) void wake?.release();
  job = undefined;
  trackingAt = 0;
  pauseReason = reason;
  ui.save("paused", reason);
  ui.save("resumeFood", !j.cal ? j.cfg : null);
  target = j.cfg.target;
  edit();
  persist(j.cfg);
  if (lower) void restoreTarget();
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
const food = foodControls((c) => {
  if (job || busy || stopping || restoring || recover) return;
  if (steakProfile()) field("preset").value = "standard";
  target = c;
  edit();
  renderFlow();
});
function steakProfile() {
  return field("preset").value === "steak";
}
function matchingBath() {
  const bath = ui.pots[field("pot").value];
  return bath?.fan && bath.litres === 10 && !bath.lid && !bath.sleeve;
}
function config(): Setup {
  const name = field("pot").value;
  return {
    target,
    boost: field("boost").valueAsNumber,
    steak: steakProfile(),
    cut: food.current().id,
    diffusivity: food.current().alpha,
    cooling:
      mock && steakProfile()
        ? measuredBath.controllerRate
        : coolingAt(ui.pots[name], fahrenheit(target)),
  };
}
function eligible() {
  return (
    mock ||
    (guide.complete() &&
      !!field("pot").value &&
      (!steakProfile() || matchingBath()))
  );
}
let cooldownResult = "";
function setupName() {
  const name = field("name").value.trim();
  if (name) return name;
  const base = [
    field("container").value.trim(),
    field("volume").value + " L",
    field("lid").checked ? "lid" : "open",
    field("sleeve").checked ? "sleeve" : "",
    field("fan").checked ? "fan" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  let candidate = base;
  for (let i = 2; Object.hasOwn(ui.pots, candidate); i++)
    candidate = base + " (" + i + ")";
  return candidate;
}
function potIssues() {
  const issues: string[] = [];
  if (job) issues.push("End the current session first.");
  else if (guide.inProgress())
    issues.push("Finish or cancel the hardware check in progress.");
  else if (stopping) issues.push("Waiting for the Nano to stop.");
  else if (restoring || recover)
    issues.push("Resolve the interrupted session above before calibrating.");
  else if (busy) issues.push("Waiting for the current Nano command.");
  if (!control)
    issues.push(
      input("nano").disabled
        ? "Connecting to the Nano…"
        : "Connect the Nano to read the bath.",
    );
  else if (control.fault)
    issues.push("Nano fault. Check the cooker and its water level.");
  else if (control.nano.needsScale)
    issues.push("Match the current water reading to the Nano display.");
  else if (!ready || water === undefined || Date.now() - bathAt > 15000)
    issues.push("Waiting for a verified bath reading and setpoint.");
  else if (motor === undefined)
    issues.push("Waiting for a motor speed reading.");
  else if (!stopping && (since || motor !== 0))
    issues.push("Stop the Nano and wait for an idle motor reading.");
  if (!field("container").value.trim())
    issues.push("Enter a container description.");
  if (!field("volume").value || !field("volume").validity.valid)
    issues.push("Enter 6–12 L of water.");
  if (field("name").value.trim() in Object.prototype)
    issues.push("Choose another setup name.");
  return issues;
}
function renderCooldown() {
  const j = job;
  const active = !!j?.cal;
  field("heat").hidden = active;
  field("abort").hidden = !active;
  field("coolProgress").hidden = !active;
  field("potConnect").hidden = active || !!control || input("nano").disabled;
  field("potVerify").hidden = active || !control?.nano.needsScale;
  field("potStop").hidden =
    !!j || !control || stopping || busy || !(since || motor);
  if (active) {
    show("coolPhase", j.stage === "Preheat" ? "Heating" : "Measuring");
    const bath = water === undefined ? "—" : scale.format(water);
    const bar = el("coolProgress") as HTMLProgressElement;
    if (j.stage === "Preheat") {
      bar.removeAttribute("value");
      show(
        "fit",
        "Bath " +
          bath +
          " · Heating to " +
          scale.format(celsius(145)) +
          ". Cooldown starts automatically.",
      );
    } else {
      bar.value =
        water === undefined
          ? 0
          : Math.max(0, Math.min(100, (145 - fahrenheit(water)) * 5));
      const rate = -slope(coolPoints) * 108;
      show(
        "fit",
        "Bath " +
          bath +
          " · Cooling to " +
          scale.format(celsius(125)) +
          " · " +
          coolPoints.length +
          " samples" +
          (coolPoints.length >= 3 && rate > 0 ? " · " + scale.rate(rate) : ""),
      );
    }
    return;
  }
  const issues = potIssues();
  field("name").placeholder = field("name").value.trim()
    ? "Automatic"
    : setupName();
  field("heat").disabled = issues.length > 0;
  show("coolPhase", issues.length ? "Setup" : "Ready");
  const text = issues.length
    ? issues.join(" ")
    : "Ready · " +
      (Object.hasOwn(ui.pots, setupName()) ? "Replace " : "Save as ") +
      setupName();
  const message =
    cooldownResult && !issues.length
      ? cooldownResult
      : [cooldownResult, text].filter(Boolean).join(" ");
  if (field("fit").textContent !== message) show("fit", message);
}
function lockCore(j: Job, index: number) {
  if (
    !latest ||
    coreIndex(latest.t, latest.meatCount, index) < 0 ||
    !connected ||
    !tracker.usable ||
    tracker.at !== last ||
    Date.now() - last >= 10000
  )
    return false;
  const next = new CoreTracker();
  if (!next.read(latest.t[index], latest.mode, latest.prediction, last))
    return false;
  j.locked = index;
  tracker = next;
  latest.core = index;
  core = latest.t[index];
  show("sensor", "Locked T" + (index + 1));
  ui.save("coreLock", { probeId, index });
  log("Core locked to T" + (index + 1));
  return true;
}
function renderCore(j: Job | undefined) {
  field("corePanel").hidden = !j || !!j.cal;
  if (!j || j.cal) return;
  const fixed = j.locked !== undefined;
  const p = connected && Date.now() - last < 10000 ? latest : undefined;
  const choice = j.locked ?? j.preferred ?? p?.core;
  const label = choice !== undefined && choice >= 0 ? "T" + (choice + 1) : "—";
  show(
    "lockState",
    (fixed
      ? "Locked "
      : j.preferred !== undefined
        ? "Selected "
        : "Suggested ") + label,
  );
  const available =
    p &&
    !p.mode &&
    p.prediction > 0 &&
    choice !== undefined &&
    coreIndex(p.t, p.meatCount, choice) >= 0;
  const other = p ? coldest(p.t, p.meatCount) : -1;
  show(
    "coreHelp",
    fixed
      ? !available
        ? "Locked channel unavailable. Check probe placement. The app won't switch sensors."
        : p && other >= 0 && p.t[choice!] - p.t[other] > 5 / 1.8
          ? "T" +
            (other + 1) +
            " reads colder. Check placement. The core stays on " +
            label +
            "."
          : "Tracking " +
            label +
            " for this cook. End the session to change the sensor."
      : "T1 is at the tip. Tap a sensor you know is in the meat. Air in the bag can make the coldest reading misleading.",
  );
  for (let i = 0; i < 6; i++) {
    const valid = !!p && !p.mode && coreIndex(p.t, p.meatCount, i) >= 0;
    const button = field("channel" + i);
    button.disabled = fixed || !valid;
    button.setAttribute("aria-pressed", String(i === choice));
    show("reading" + i, valid ? scale.format(p!.t[i]) : "—");
  }
  field("autoCore").hidden = fixed || j.preferred === undefined;
  show("insert", "Food added · Lock " + label);
  return !!available;
}
function renderDiagram() {
  const p =
    connected && latest && !latest.mode && Date.now() - last <= 10000
      ? latest
      : undefined;
  const cold = p && p.prediction ? coldest(p.t, p.meatCount) : -1;
  const fixed = job?.locked;
  for (let i = 0; i < 8; i++) {
    const dot = el("dot" + i);
    dot.classList.toggle("cold", i === cold);
    dot.classList.toggle("pinned", i === fixed);
    dot.classList.toggle("outside", !p || i >= p.meatCount);
  }
  show(
    "coldSpot",
    p && cold >= 0
      ? "Coldest T" + (cold + 1) + " · " + scale.format(p.t[cold])
      : p
        ? "Check insertion"
        : "Waiting for probe",
  );
  show("pinStatus", fixed === undefined ? "No lock" : "Locked T" + (fixed + 1));
  show(
    "mapLock",
    fixed === undefined
      ? ""
      : p && tracker.usable
        ? "Core " + scale.format(p.t[fixed])
        : "Core unavailable",
  );
}
function renderFlow() {
  renderDiagram();
  const j = job,
    cfg = j?.cfg ?? config(),
    pot = field("pot").value;
  const steak = steakProfile();
  food.render(scale, target);
  const chicken = food.current().protein === "Chicken";
  const matched = !!pot && (!steak || matchingBath());
  field("autoSetup").hidden = !!j || eligible();
  show(
    "modeInfo",
    j?.cal
      ? "Pot calibration active."
      : j
        ? "Automatic control active. The app sends setpoints to the Nano."
        : "After you confirm Start, the app starts the Nano and adjusts its setpoint. Stay nearby and keep this page visible.",
  );
  const missing = [];
  if (!guide.complete())
    missing.push(
      "Complete the hardware checks with this Nano and probe connected.",
    );
  if (!matched)
    missing.push(
      steak
        ? "Select a calibrated 10 L open bath with the fan on and sleeve off."
        : "Select a calibrated pot below.",
    );
  show("checksNeeded", missing.join(" "));

  field("steakInfo").hidden = !steak;
  if (steak)
    show(
      "steakInfo",
      `${scale.format(celsius(40))} start · ${scale.format(celsius(130))} target · 10 L. ` +
        (mock
          ? `Fan-off calibration · ${scale.rate(measuredBath.controllerRate)} near target. Demo readings are accelerated.`
          : "This preset requires an open tub with the fan on. Select a matching calibration."),
    );

  const blocked = busy || stopping || restoring || !!recover;
  const good = ready && !!control && !control.fault && !blocked;
  const fresh =
    connected &&
    !!latest &&
    tracker.usable &&
    tracker.at === last &&
    Date.now() - tracker.at < 10000 &&
    tracker.value !== undefined;
  const configured =
    cfg.target >= 0 &&
    cfg.target <= celsius(180) &&
    cfg.boost >= 0 &&
    cfg.boost <= 25 &&
    field("litres").valueAsNumber >= 6 &&
    (!field("thickness").value || field("thickness").validity.valid) &&
    field("litres").valueAsNumber <= 12;
  const reason =
    chicken && cfg.target < celsius(165)
      ? "Choose a chicken target of at least " +
        scale.format(celsius(165)) +
        "."
      : steak && !mock && !matchingBath()
        ? "Calibrate a 10 L open setup with fan on and sleeve off."
        : !configured
          ? "Check target, optional thickness and water volume (6–12 L)."
          : !eligible()
            ? "Automatic locked. See the checklist above."
            : !good
              ? "Connect the Nano and wait for a verified reading."
              : !fresh
                ? "Connect and insert the probe. Waiting for a valid normal reading."
                : since
                  ? "Stop the current run before starting automatic control."
                  : "";
  show(
    "limits",
    (pot || (steak && mock)
      ? scale.rate(cfg.cooling)
      : "Slow cooling assumed") +
      " · Initial setpoint " +
      temp(cap(cfg)) +
      unit() +
      ". " +
      (!j ? reason : ""),
  );
  const fit = j?.feedback.fit;
  const boost = Number(field("boost").value);
  const balance =
    boost === 8
      ? "Most even"
      : boost === 10
        ? "Default"
        : boost === 18
          ? "Fastest"
          : boost < 10
            ? "More even"
            : boost <= 12
              ? "Balanced"
              : "Faster";
  const activeSlider = !!cfg.boost && !j?.cal;
  const requested = cfg.target + cfg.boost / 1.8;
  show("balance", activeSlider ? balance : j?.cal ? "Calibrating" : "Constant");
  show(
    "outerGoal",
    activeSlider && Number.isFinite(target)
      ? scale.format(evenLimit(cfg))
      : "—",
  );
  show(
    "bathCap",
    !j?.cal && Number.isFinite(target) ? scale.format(cap(cfg)) : "—",
  );
  field("boost").setAttribute(
    "aria-valuetext",
    balance + " · +" + scale.difference(boost / 1.8),
  );
  show(
    "speed",
    j?.cal
      ? "Water calibration in progress."
      : "Requested bath +" +
          scale.difference(cfg.boost / 1.8) +
          ". " +
          (cap(cfg) < requested - 1e-6
            ? steak && boost > 12
              ? "The steak preset caps extra heat at +" +
                scale.difference(12 / 1.8) +
                " and may reduce it further for cooling. "
              : "Cooling or the temperature ceiling limits the bath. "
            : "") +
          "Faster settings allow a hotter outer layer, measured in the model ¼ inch below the surface.",
  );
  show(
    "profile",
    fit
      ? (fit.good ? "Estimated center " : "Cold sensor fallback ") +
          temp(fit.center) +
          unit() +
          " · " +
          (fit.good
            ? "¼ inch " +
              temp(fit.depth(6.35)) +
              unit() +
              " · τ " +
              Math.round(fit.tau / 60) +
              " min"
            : "Check probe placement") +
          (fit.source === "warm"
            ? " · warm core fit error "
            : " · profile fit error ") +
          scale.difference(fit.rmse, 2) +
          " · uncertainty ±" +
          scale.difference(fit.uncertainty, 2) +
          (latest && latest.prediction >= 2
            ? " · probe estimate " + temp(latest.estimatedCore) + unit()
            : "")
      : "",
  );
  show(
    "remind",
    j
      ? (
          j.notice +
          " " +
          (waterReminder((Date.now() - j.start) / 1000, !!ui.pots[pot]?.fan)
            ? "Check the water level. Use the lid when holding."
            : "")
        ).trim()
      : "",
  );
  show("phase", j?.stage ?? (pauseReason ? "Paused" : "Idle"));
  show("suggest", j ? temp(j.set) + unit() : "—");
  field("begin").disabled = !!reason;
  field("begin").hidden = !!j;
  field("dial").hidden = !mock || !j || !!j.cal;
  field("dial").disabled = blocked;
  field("insert").hidden = !j || !!j.cal || j.stage !== "Preheat";
  const hasChannel = renderCore(j);
  field("insert").disabled =
    !hasChannel ||
    !fresh ||
    !good ||
    !since ||
    water === undefined ||
    !j ||
    Math.abs(water - j.set) > 0.4;
  field("finish").hidden = !j || !!j.cal;
  for (const id of [
    "protein",
    "cut",
    "doneness",
    "preset",
    "pot",
    "litres",
    "thickness",
    "volume",
    "fan",
    "container",
    "lid",
    "sleeve",
    "boost",
    "name",
    "minus",
    "plus",
    "target",
  ])
    field(id).disabled = !!j || blocked;
  if (!activeSlider) field("boost").disabled = true;
  if (pot) field("litres").disabled = true;
  if (steak)
    for (const id of ["target", "minus", "plus", "litres", "thickness"])
      field(id).disabled = true;
  if (j || blocked)
    for (const id of ["apply", "start", "timer"]) field(id).disabled = true;
  renderCooldown();
  guide.refresh();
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
  const savedLock = ui.get<{ probeId: string; index: number } | null>(
    "coreLock",
    null,
  );
  const needsOriginal =
    savedLock &&
    (probeId !== savedLock.probeId ||
      !latest ||
      coreIndex(latest.t, latest.meatCount, savedLock.index) < 0);
  field("resumeButton").disabled = !good || !fresh || !!needsOriginal;
  if (!savedLock) show("resumeButton", "Resume at target");
  if (!field("resumeButton").hidden && savedLock)
    show(
      "resumeButton",
      needsOriginal
        ? "Reconnect original probe · Check T" + (savedLock.index + 1)
        : "Resume at target · Locked T" + (savedLock.index + 1),
    );
  if (j && !j.cal) {
    let guide =
      j.stage === "Preheat"
        ? field("insert").disabled
          ? water !== undefined && water > j.set + 0.4
            ? "Bath above setpoint. Wait for it to cool to " +
              scale.format(j.set) +
              " before adding food."
            : "Preheating. Wait for the bath and probe."
          : "Bath ready. Add food and confirm below."
        : j.stage === "Hold"
          ? j.notice
            ? "Check the Nano and the bath temperature."
            : "Holding final setpoint. Turn off any fan and put the lid on."
          : "Tracking core temperature.";
    if (water !== undefined && water > j.set + 0.6 && j.stage !== "Preheat")
      guide +=
        " Add ice gradually, about " +
        Math.round(
          (1000 * field("litres").valueAsNumber * (water - j.set)) /
            (80 + j.set),
        ) +
        " g total. Allow about the same number of mL of headroom.";
    show("guide", guide);
  } else show("guide", "");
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
    j.lastWrite = Date.now();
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
  if (!cal && food.current().protein === "Chicken" && target < celsius(165))
    return;
  if (!cal && !eligible()) return;
  if (cal && (potIssues().length || document.hidden)) return;
  const cfg = cal
    ? { target: celsius(120), boost: 25, cooling: 0.3, calibration: true }
    : config();
  const set = resume
    ? cfg.target
    : cal
      ? cfg.target + cfg.boost / 1.8
      : cap(cfg);
  if (
    !mock &&
    !confirm(
      (resume
        ? "Resume at final target only"
        : cal
          ? "Start supervised plain-water calibration for " +
            cal +
            (Object.hasOwn(ui.pots, cal) ? " and replace its saved curve" : "")
          : "Start automatic feedback control") +
        "? Initial " +
        temp(set) +
        unit() +
        ", final " +
        temp(cfg.target) +
        unit() +
        (cal
          ? ". The app will lower the setpoint automatically, measure to " +
            scale.format(celsius(125)) +
            " and request Stop."
          : ".") +
        " Stay nearby. If the page closes, the Nano may keep heating.",
    )
  )
    return;
  if (
    !cal &&
    (!tracker.usable ||
      tracker.at !== last ||
      Date.now() - tracker.at >= 10000 ||
      !connected ||
      !latest)
  )
    return;
  if (window.AudioContext) {
    audio ??= new AudioContext();
    void audio.resume();
  }
  const j: Job = {
    cfg,
    set,
    start: Date.now(),
    lastWrite: 0,
    lastStep: 0,
    stage: resume ? "Hold" : "Preheat",
    cal,
    feedback: session(),
    notice: "",
  };
  if (resume) {
    const saved = ui.get<{ probeId: string; index: number } | null>(
      "coreLock",
      null,
    );
    if (
      !latest ||
      (saved && saved.probeId !== probeId) ||
      !lockCore(j, saved?.index ?? latest.core)
    )
      return;
  } else ui.save("coreLock", null);
  pauseReason = "";
  ui.save("paused", "");
  job = j;
  coolPoints = [];
  trackingAt = resume ? Date.now() : 0;
  ui.save("active", cfg);
  ui.save("resumeFood", cal ? null : cfg);
  ui.save("device", deviceId);
  resumeTarget = cal ? null : cfg.target;
  ui.save("resumeTarget", resumeTarget);
  ui.start(
    cal
      ? "Calibration · " + cal
      : (cfg.steak
          ? mock
            ? "Steak demo · "
            : "Fan steak · "
          : food.current().protein + " " + food.current().name + " · ") +
          "Automatic" +
          " · " +
          temp(cfg.target) +
          unit(),
  );
  if (cal) cooldownResult = "";
  void write(j, !since);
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
    j.cal ? 0 : (now - tracker.at) / 1000,
    j.stage === "Hold" ? 0 : (now - j.start) / 1000,
    document.hidden,
  );
  if (issue || now - bathAt > 15000) {
    if (j.cal) {
      void stop();
      warn(
        (issue || "Bath readings stale") +
          ". Calibration stopped. Verify the cooker.",
      );
      return;
    }
    pauseFlow(issue || "Bath readings stale", true);
    return;
  }
  if (j.cal) {
    // Only advance on a complete poll after the verified start or setpoint write.
    if (
      busy ||
      reading ||
      !ready ||
      water === undefined ||
      bathAt <= j.lastWrite
    )
      return;
    if (!motor || motor < 0) {
      void stop();
      warn("Calibration lost the motor reading. Stop requested.");
      return;
    }
    if (j.stage === "Preheat") {
      if (Math.abs(water - celsius(145)) <= 0.5 / 1.8) {
        j.stage = "Hold";
        j.set = j.cfg.target;
        coolPoints.push([bathAt / 1000, water]);
        void write(j);
      }
      return;
    }
    if (j.stage === "Hold" && coolPoints.at(-1)?.[0] !== bathAt / 1000) {
      coolPoints.push([bathAt / 1000, water]);
      const rate = -slope(coolPoints) * 108;
      if (water <= celsius(125)) {
        if (coolPoints.length >= 8 && rate > 0 && Number.isFinite(rate)) {
          const curveFit = curve(coolPoints);
          if (!(curveFit.rate > 0)) {
            warn("Cooling fit failed. Repeat calibration.");
            void stop();
            return;
          }
          ui.record(j.cal, {
            ...curveFit,
            container: field("container").value,
            litres: field("volume").valueAsNumber,
            lid: field("lid").checked,
            sleeve: field("sleeve").checked,
            fan: field("fan").checked,
          });
          cooldownResult =
            "Saved " +
            j.cal +
            " · " +
            scale.rate(curveFit.rate) +
            " at " +
            scale.format(celsius(130)) +
            ".";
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
    !tracker.usable ||
    tracker.value === undefined ||
    tracker.at !== last ||
    now - tracker.at > 10000
  )
    return;
  j.lastStep = now;

  if (!latest || latest.core < 0 || water === undefined) return;
  const row = {
    time: Math.floor((now - trackingAt) / 1000),
    bath: water,
    t: latest.t,
    meatCount: latest.meatCount,
    locked: j.locked,
    readback: bathAt > j.lastWrite ? actual : undefined,
    bathTime: (bathAt - trackingAt) / 1000,
  };
  const prediction =
    latest.prediction >= 2 && latest.prediction <= 4
      ? latest.estimatedCore
      : undefined;
  const decision = update(
    j.feedback,
    j.cfg,
    row,
    j.stage,
    j.set,
    tracker.value,
    prediction,
    "planner",
    field("thickness").valueAsNumber * 25.4 || undefined,
  );
  const fit = j.feedback.fit!,
    projection = j.feedback.forecast;
  const constant = j.stage === "Hold" && Math.abs(water - j.cfg.target) < 0.2;
  const seconds = constant
    ? eta(fit.tau, water, fit.center, j.cfg.target - 1 / 1.8)
    : projection?.arrival;
  show(
    "eta",
    fit.good && row.time >= 120 && seconds && seconds > 0
      ? "~" +
          Math.ceil(seconds / 60) +
          " min to target −" +
          scale.difference(1 / 1.8)
      : "—",
  );
  if (decision.issue) {
    j.notice = decision.issue + " Boost ended. " + "Check the Nano.";
    alerts = decision.issue;
    logRow("Fit warning");
    navigator.vibrate?.([300, 200, 300]);
  }
  const change = decision.set !== j.set;
  if (change && !decision.issue && now - j.lastWrite < 10000) return;
  j.stage = decision.phase;
  trajectory(
    j.stage === "Hold"
      ? Array(61).fill(j.cfg.target)
      : (projection?.path ?? []),
  );
  if (change) {
    j.set = decision.set;
    void write(j);
  }
  renderFlow();
}
function setupFlow() {
  field("loss").hidden = !mock;
  field("preset").onchange = () => {
    if (steakProfile()) {
      food.restore("steak");
      target = celsius(130);
      edit();
      field("boost").value = "12";
      field("thickness").value = "1.5";
      const match = Object.entries(ui.pots).find(
        ([, b]) => b.fan && b.litres === 10 && !b.lid && !b.sleeve,
      );
      if (!matchingBath()) field("pot").value = match?.[0] ?? "";
      field("litres").value = "10";
    } else {
      field("boost").value = "10";
      field("thickness").value = "";
    }
    render();
  };
  field("resume").insertAdjacentHTML(
    "afterend",
    '<button id="resumeButton" hidden>Resume at target</button>',
  );
  const active = ui.get<Setup | null>("active", null);
  const prior =
    active ?? (pauseReason ? ui.get<Setup | null>("resumeFood", null) : null);
  if (prior) {
    if (prior.calibration) resumeTarget = null;
    if (prior.cut) {
      food.restore(prior.cut);
      field("boost").value = String(prior.boost || 10);
      if (prior.steak) {
        field("preset").value = "steak";
        field("thickness").value = "1.5";
        field("litres").value = "10";
      }
    }
    target = prior.target;
    if (active) {
      persist(active);
      pauseReason = "Interrupted session";
    }
    ui.tab("cook");
  }
  field("resumeButton").onclick = () => {
    if (resumeTarget !== null) {
      target = resumeTarget;
      edit();
      begin("", true);
    }
  };
  field("dial").onclick = () => {
    if (mock && job) {
      sim.dial(job.cfg.target - 1);
      void poll();
    }
  };
  field("goChecks").onclick = () => {
    ui.tab("cal");
    el(!guide.complete() ? "wizard" : "cooldown").scrollIntoView({
      block: "center",
    });
  };
  field("begin").onclick = () => begin();
  el("cooldown").addEventListener("input", () => {
    cooldownResult = "";
  });
  field("potConnect").onclick = () => field("nano").click();
  field("potVerify").onclick = () =>
    field("scaleCard").scrollIntoView({ block: "center" });
  field("potStop").onclick = () => void stop();
  field("heat").onclick = () => {
    renderCooldown();
    if (!field("heat").disabled) begin(setupName());
  };
  field("abort").onclick = () => void stop();
  field("finish").onclick = () => void stop();
  for (let i = 0; i < 6; i++)
    field("channel" + i).onclick = () => {
      if (job && !job.cal && job.stage === "Preheat") {
        job.preferred = i;
        renderFlow();
      }
    };
  field("autoCore").onclick = () => {
    if (job && job.stage === "Preheat") {
      job.preferred = undefined;
      renderFlow();
    }
  };
  field("insert").onclick = () => {
    if (
      job &&
      !job.cal &&
      job.stage === "Preheat" &&
      !field("insert").disabled &&
      latest &&
      lockCore(job, job.preferred ?? latest.core)
    ) {
      job.stage = "Boost";
      trackingAt = Date.now();
      logRow("Core locked");
      render();
      tick();
    }
  };
  document.addEventListener("input", (e) => {
    if (e.target !== field("doneness")) renderFlow();
  });
  document.addEventListener("change", renderFlow);
}

let bench: AbortController | undefined,
  motor: number | undefined,
  probeId = "";
async function runBench(kind: BenchKind) {
  const c = control;
  if (
    !c ||
    busy ||
    stopping ||
    reading ||
    !ready ||
    since ||
    job ||
    recover ||
    restoring ||
    c.fault
  )
    throw Error("Wait for idle and retry.");
  const task = new AbortController();
  bench = task;
  busy = true;
  render();
  try {
    if (!mock && window.AudioContext) {
      audio ??= new AudioContext();
      void audio.resume();
    }
    return await testCooker(
      c,
      kind,
      task.signal,
      () => scale,
      guide.status,
      (line) => log("Hardware " + kind + " · " + line),
      (value, rpm, bath) => {
        actual = value;
        motor = rpm;
        water = bath;
        bathAt = Date.now();
        running(rpm > 0);
      },
    );
  } catch (e) {
    if (!task.signal.aborted) warn("Hardware test stopped. " + String(e));
    throw e;
  } finally {
    busy = false;
    bench = undefined;
    render();
  }
}
const guide = hardware(
  ui,
  mock,
  () => ({
    ready: ready && !control?.fault,
    connected,
    water,
    core,
    display: scale,
    motor,
    actual,
    at: bathAt,
    last,
    blocked: !!(job || busy || stopping || recover || restoring),
    running: !!since,
    pair: mock
      ? "mock"
      : deviceId && probeId
        ? JSON.stringify([deviceId, probeId])
        : "",
  }),
  runBench,
  () => void stop(),
  (ice) => sim.reference(ice),
);
ui.setScale(scale);
setupFlow();
resetButton(true);
resetButton(false);
edit();
if (mock) {
  const params = new URLSearchParams(location.search);
  if (params.get("bath") === "1" || params.get("fan") === "1") {
    void import("./sim/comparison").then(({ comparison }) => {
      redrawComparison = comparison(() => scale);
    });
  } else {
    const link = document.createElement("a");
    link.href = "?mock=1&bath=1";
    link.textContent = "Compare steak simulations →";
    el("note").after(link);
  }
  void connect(false);
  void connect(true);
}
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  const sw = navigator.serviceWorker;
  const registration = sw.register("./sw.js", { updateViaCache: "none" });
  const notify = (text: string, reload = false) => {
    show("updateStatus", text);
    el("updates").hidden = false;
    el("reload").hidden = !reload;
  };
  const failed = () => notify("Couldn’t check for updates. Try again online.");
  void registration.catch(failed);
  let checking = false;
  const askVersion = async () =>
    (await sw.ready).active?.postMessage("version");
  sw.addEventListener("message", (e) => {
    if (typeof e.data?.build !== "string") return;
    if (e.data.build !== (build || ""))
      notify(
        "Update available " + (e.data.build ? "v" + e.data.build : ""),
        true,
      );
    else if (checking) notify(version + " is up to date.");
    checking = false;
  });
  sw.addEventListener("controllerchange", () => void askVersion());
  void askVersion();
  input("version").disabled = false;
  el("version").onclick = async () => {
    notify("Checking for updates…");
    try {
      const reg = await registration;
      await reg.update();
      checking = true;
      if (!reg.installing && !reg.waiting) await askVersion();
      setTimeout(() => {
        if (checking) {
          checking = false;
          failed();
        }
      }, 15000);
    } catch {
      failed();
    }
  };
  el("dismissUpdate").onclick = () => {
    el("updates").hidden = true;
    checking = false;
  };
  el("reload").onclick = () => {
    if (
      job ||
      since ||
      busy ||
      stopping ||
      restoring ||
      recover ||
      control ||
      connected ||
      input("nano").disabled ||
      input("probe").disabled
    ) {
      notify("End the session and disconnect devices before reloading.", true);
      return;
    }
    location.reload();
  };
}
render();
plot(f);
setInterval(() => {
  if (mock) {
    sim.advance();
    if (connected) sample(sim.sample());
  }
  if (connected && (!last || Date.now() - last > 10000)) {
    core = undefined;
    badge(true, "Stale");
  }
  if ((ready || water !== undefined) && Date.now() - bathAt > 15000) {
    ready = false;
    water = undefined;
    badge(false, "Stale");
  }
  render();
  plot(f, water, core, actual);
}, 1000);
setInterval(() => {
  if (guide.keepAwake() && !wake) void lock();
  else if (!guide.keepAwake() && !since && !job && wake) void wake.release();
  tick();
}, 1000);
setInterval(() => void poll(), mock ? 1000 : 5000);
