import {
  choose,
  BluetoothTimeout,
  type ProbeAttempt,
  connectNano,
  connectProbe,
  SensorReadCancelled,
} from "./ble/link";
import {
  appendHistory,
  historyCsv,
  trackHistory,
  validHistory,
} from "./control/probeHistory";
import { tolerance } from "./control/longCook";
import { ProbePower, type PowerState } from "./ble/probePower";
import { Prediction } from "./ble/prediction";
import { diagnostics } from "./ble/diagnostics";
import { shareText } from "./ui/share";
import { probeAdvice, stageLabel } from "./ble/probeHelp";
import { NanoClient } from "./ble/NanoClient";
import { Override, Supervisor } from "./control/Supervisor";
import { CoreTracker, coreIndex, coldest } from "./control/core";
import { probe, sameProbeSample } from "./protocol/probe";
import { Cmd, nanoFaults, value } from "./protocol/nano";
import { celsius, fahrenheit, temperature } from "./temperature";
import {
  HoldClock,
  duration,
  totalTime,
  validCheckpoint,
  type Checkpoint,
} from "./control/longCook";
import { renderComparison } from "./ui/holdComparison";
import { longPanel } from "./ui/longPanel";
import { renderPreview } from "./ui/previewPanel";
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
import {
  earlyImmersion,
  session,
  update,
  type Feedback,
} from "./control/feedback";
import { plot, trajectory } from "./ui/chart";

import { hardware, type BenchKind } from "./calibration/hardware";
import { testCooker } from "./calibration/bench";
import { panes } from "./ui/panes";
import { foodControls } from "./ui/food";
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
const long = longPanel();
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
const sim = simulator(
  log,
  mock && new URLSearchParams(location.search).has("early"),
);
const dialog = document.querySelector("dialog")!;
let audio: AudioContext | undefined, wake: WakeLockSentinel | undefined;
function warn(msg: string) {
  log(msg);
  show(
    "alarm",
    msg +
      " The bath may still be hot. Check the Nano and use its own controls.",
  );
  if (!dialog.open) dialog.showModal();
  ring();
}
function ring() {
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
const bt = diagnostics(
  ui,
  version,
  mock,
  () => scale,
  (low, rssi) => {
    field("probeSignal").hidden = !low;
    if (rssi !== undefined)
      log(
        (low ? "Probe signal low" : "Probe signal recovered") +
          " · " +
          rssi +
          " dBm",
      );
    if (low && !dialog.open) navigator.vibrate?.(180);
  },
);
const unit = () => scale.symbol;
const temp = (v?: number) =>
  v === undefined ? "—" : scale.fromC(v).toFixed(1);
function edit() {
  input("target").value = temp(target);
  show("degrees", unit());
  for (const id of ["f", "c"])
    el(id).classList.toggle("on", f === (id === "f"));
}
let directProbe = false;
function checkInterval() {
  const c = job?.hold?.data;
  if (
    !directProbe ||
    !connected ||
    !c?.slow ||
    !c.checkMinutes ||
    !c.history ||
    c.history.warning ||
    c.history.retry ||
    !tracker.usable ||
    latest?.mode !== 0 ||
    latest.core !== c.sensor
  )
    return 0;
  return c.checkMinutes * 60000;
}
function probeDelay() {
  const c = job?.hold?.data;
  if (!c?.slow) return 2000;
  if (c.history?.pending.length) return 2000;
  return (
    checkInterval() ||
    Math.min(4000, Math.max(2000, (c.history?.period ?? 5000) - 500))
  );
}
function slowHold() {
  return !!job?.hold?.data.slow;
}
function render() {
  if (slowHold() && document.hidden) return;
  for (const [id, v] of [
    ["water", water],
    ["core", core],
  ] as const)
    el(id).innerHTML = temp(v) + "<sup>" + unit() + "</sup>";
  const battery = el("probeBattery");
  const low = connected && Date.now() - last < 10000 ? latest?.low : undefined;
  const label = low === undefined ? "" : low ? "Battery low" : "Battery OK";
  if (battery.textContent !== label) {
    battery.hidden = !label;
    battery.classList.toggle("low", !!low);
    battery.textContent = label;
  }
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
  for (const id of ["stop", "halt"]) input(id).disabled = !control || stopping;
  document.body.classList.toggle(
    "stopAvailable",
    !!control &&
      !!(
        busy ||
        job ||
        stopping ||
        stopPending ||
        recover ||
        pauseReason ||
        control.fault
      ),
  );
  renderPower();
  const prep = field("prepProbe");
  const canPrepare = connected && !mock && !job && !guide.inProgress();
  prep.hidden =
    !canPrepare ||
    (!instant && !predictionBlocked) ||
    !!ownedPrediction(probeId);
  if (!prep.hidden)
    show("prepProbe", "Prepare probe · " + scale.format(prepareTarget()));
  field("clearProbe").hidden = !canPrepare || !ownedPrediction(probeId);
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
  if (
    !wake &&
    !slowHold() &&
    !document.hidden &&
    (since || job || guide.keepAwake() || bt.running)
  )
    try {
      wake = await navigator.wakeLock.request("screen");
      if (slowHold()) void wake.release();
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
  // A Stop must supersede any queued recovery setpoint, including after a reload.
  ui.save("stopPending", deviceId);
  stopPending = true;
  endSession("Stopped");
  stopping = true;
  render();
  try {
    await c.stop();
    if (control === c) {
      ui.save("stopPending", null);
      stopPending = false;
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
  if (job?.hold)
    holdEvent(job.hold.data, "Nano fault · " + reason + ". Stop requested.");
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
    if (n.needsScale) {
      ready = false;
      if (job) {
        if (job.cal) void stop();
        else pauseFlow("Water units changed. Verify the Nano display.", true);
        return;
      }
    }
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
    const previous = actual;
    actual = t;
    if (previous !== undefined && Math.abs(t - previous) > 0.04) {
      const hold = job?.hold?.data;
      if (hold) {
        holdEvent(
          hold,
          "Nano adjusted to " +
            scale.format(t) +
            ". Timing against " +
            scale.format(hold.target) +
            ".",
        );
      } else {
        override();
        show(
          "info",
          "Setpoint changed on the Nano. Review before applying a new target.",
        );
      }
    }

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
    if (stopPending && r.motor === 0 && !stopping) {
      stopPending = false;
      ui.save("stopPending", null);
      show("info", "Nano motor is idle.");
    }
    if (!stopPending && recover && !busy) void restoreTarget();
  } catch (e) {
    if (c === control && !(e instanceof SensorReadCancelled)) {
      ready = false;
      actual = undefined;
      badge(false, "Check");
      progress(false, step + " · " + String(e));
      show("info", String(e));
      if (job) {
        if (!sleepRecovery()) pauseFlow(String(e), true);
      } else if (since) warn(String(e));
    }
  } finally {
    reading = false;
    render();
  }
}
// Two tabs can share a browser's GATT connection. Only the owning tab may
// send commands or disconnect the device.
async function claimDevice(id: string) {
  if (!navigator.locks) return () => {};
  return new Promise<() => void>((resolve, reject) => {
    void navigator.locks
      .request("sous-speed:" + id, { ifAvailable: true }, (lock) => {
        if (!lock) {
          reject(
            Error(
              "Device in use. Disconnect it in the other Sous Speed tab first.",
            ),
          );
          return;
        }
        return new Promise<void>((release) => resolve(release));
      })
      .catch(reject);
  });
}
let rememberedPair: BluetoothDevice[] | undefined;
async function loadPair() {
  if (mock || !navigator.bluetooth?.getDevices) return;
  try {
    const devices = await navigator.bluetooth.getDevices();
    const cooker = devices.find((d) => d.id === ui.get("lastNano", ""));
    const probe = devices.find((d) => d.id === ui.get("lastProbe", ""));
    if (cooker && probe && cooker !== probe) {
      rememberedPair = [cooker, probe];
      render();
    }
  } catch {
    /* Device pickers remain available. */
  }
}
field("reconnect").onclick = () => {
  if (
    !rememberedPair ||
    control ||
    connected ||
    input("nano").disabled ||
    input("probe").disabled
  )
    return;
  const [n, p] = rememberedPair;
  field("reconnect").hidden = true;
  void connect(false, n, 1000, undefined, "direct", true);
  void connect(true, p, 1000, undefined, "direct", true);
};
let power: ProbePower | undefined;
function setupPower(id: string) {
  const key = "probePower:" + id;
  const saved = ui.get<PowerState>(key, "none");
  return new ProbePower(
    id,
    saved === "owned" || saved === "restore" ? saved : "none",
    (state) => ui.save(key, state),
    (text, verified) => {
      if (probeId !== id) return;
      const label = field("powerNote");
      if (label.textContent !== text) {
        show("powerNote", text);
        if (text) log("Power · " + text);
      }
      label.classList.toggle("verified", verified);
      renderPower();
    },
  );
}
function renderPower() {
  const action = power?.action;
  const button = field("powerAction");
  button.hidden = !connected || !action || !!job || !!interrupted || !!since;
  if (action && button.textContent !== action) show("powerAction", action);
}
field("powerAction").onclick = () => {
  if (connected && !job && !interrupted && !since && power?.action)
    power.toggle();
};
let lastProbeFrame: Uint8Array | undefined;
let lastFull: number | undefined;
let instant = false;
let prepared: number | undefined;
let predictionBlocked = false;
const probeCooldownMs = 6000;
const released = new Map<string, number>();
function markReleased(d?: BluetoothDevice) {
  if (d) released.set(d.id, performance.now() + probeCooldownMs);
}
function waitForProbe(
  until: number,
  why: string,
  go: () => void,
  cancelled = () => false,
) {
  const tick = () => {
    if (cancelled()) return;
    const left = until - performance.now();
    if (left <= 0) {
      go();
      return;
    }
    badge(true, "Retrying");
    progress(
      true,
      why + " · waiting for Bluetooth · " + Math.ceil(left / 1000) + " s",
    );
    window.setTimeout(tick, Math.min(1000, Math.ceil(left)));
  };
  tick();
}
function predictionNote(msg: string) {
  if (field("predictionNote").textContent !== msg) {
    show("predictionNote", msg);
    if (msg) log("Probe · " + msg);
  }
}
function ownedPrediction(id: string) {
  const n = ui.get<number>("probePrediction:" + id, 0);
  return Number.isInteger(n) && n > 0 && n <= 1023 ? n : 0;
}
function desiredPrediction() {
  if (predictionBlocked) return undefined;
  if (job) return job.cal ? undefined : Math.round(job.cfg.target * 10);
  return prepared;
}
// A stalled optional history request must not force repeated GATT reconnects.
const historyCooldown = new WeakMap<Checkpoint, number>();
function manageProbe(d: BluetoothDevice, signal: AbortSignal) {
  if (power?.id !== d.id) power = setupPower(d.id);
  const mode = power;
  mode.reconnect();
  signal.addEventListener("abort", () => mode.disconnect(), { once: true });
  const manager = new Prediction(
    d,
    signal,
    desiredPrediction,
    () => ownedPrediction(d.id),
    (raw) => ui.save("probePrediction:" + d.id, raw),
    (msg, state) => {
      if (signal.aborted || probeId !== d.id) return;
      predictionNote(msg);
      if (state === "blocked") predictionBlocked = true;
      if (state === "done") prepared = undefined;
    },
  );
  let failures = 0;
  return async (b: Uint8Array) => {
    const c = job?.hold?.data ?? interrupted;
    const time = Date.now();
    // Leave the last log anchor intact while suspended. This lets us fetch
    // the entire unmonitored span even if a few background reads arrived.
    if (
      c?.sleepAt !== undefined &&
      document.hidden &&
      (!job?.hold ||
        !ready ||
        time - bathAt > 15000 ||
        time - c.sleepAt > 15000)
    )
      return;
    if (c && c.probe === d.id) captureSleep(c, time);
    const before = c?.history?.through;
    const h = c && d.id === c.probe ? trackHistory(c, b, time) : undefined;
    if (
      h &&
      c &&
      before !== undefined &&
      h.through > before + 1 &&
      checkInterval() &&
      !h.pending.at(-1)?.aligned
    ) {
      h.warning = "Probe log timing changed. Using frequent readings.";
      holdEvent(c, h.warning, true);
    }
    if (h && before !== undefined && h.through > before + 1) {
      if (!checkInterval()) job?.hold?.breakInterval(time);
      ui.save("long", c);
    }
    if (job && !job.cal) mode.ensureOn();
    // A wet probe can go to sleep as soon as standby is restored.
    // Give the prediction clear command a chance to finish first.
    if (!mode.restoring || desiredPrediction() !== 0 || !ownedPrediction(d.id))
      await mode.status(b, manager, signal);
    await manager.status(b);
    const current = () =>
      !signal.aborted && c === (job?.hold?.data ?? interrupted);
    const gap = h?.pending[0];
    if (
      !c ||
      !h ||
      !gap ||
      !current() ||
      (document.hidden && !checkInterval()) ||
      failures >= 2 ||
      time < (historyCooldown.get(c) ?? 0)
    )
      return;
    // Yield to a live status poll between batches. Never feed a historical
    // record to sample(), the controller or the verified hold clock.
    try {
      const samples = await manager.readLogs(
        gap.first,
        Math.min(gap.first + 59, gap.last),
      );
      // Wait for the next real Nano interval to cover the right-hand log
      // anchor. No radio operation is queued while the app waits.
      if (checkInterval() && gap.aligned && gap.last === samples.at(-1)?.seq) {
        const until = time + 12000;
        while (
          current() &&
          checkInterval() &&
          Date.now() < until &&
          (h.trace?.at(-1)?.[1] ?? 0) < time
        )
          await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!current()) return;
      const wasComplete = c.completed;
      const oldTotal = totalTime(c);
      const priorProbeOnly = c.probeOnly ?? 0;
      const reached = c.reached;
      appendHistory(h, samples, c);
      const goalChanged = wasComplete !== c.completed;
      const seconds = Math.round((totalTime(c) - oldTotal) / 1000);
      failures = 0;
      h.retry = false;
      const excursion =
        reached &&
        samples.some(
          (x) => Math.abs(x.t[c.sensor] - c.target) > tolerance + 1e-9,
        );
      if (checkInterval() && job?.hold) {
        const clock = job.hold;
        for (const row of h.samples.slice(-samples.length)) {
          if (row.bath === undefined) continue;
          const event = clock.immersion.observe(
            row.at,
            row.bath,
            row.t[c.sensor],
            row.t,
          );
          if (event) holdEvent(c, event.message, event.alarm);
        }
      }
      if (
        goalChanged ||
        excursion ||
        (!h.pending.length &&
          (!checkInterval() ||
            seconds ||
            (c.probeOnly !== priorProbeOnly && !!c.probeOnly)))
      ) {
        const note =
          "Recovered " +
          h.samples.length +
          " probe readings in this cook. " +
          (c.probeOnly &&
          (c.probeOnly !== priorProbeOnly || goalChanged || !h.pending.length)
            ? duration(c.probeOnly) +
              " probe-only time included. Bath unknown. "
            : "") +
          (excursion
            ? "Locked sensor outside target band during a gap. Check the cook. "
            : "") +
          (seconds
            ? "Timer corrected by " +
              (seconds > 0 ? "+" : "") +
              seconds +
              " s for this batch. "
            : "") +
          (goalChanged
            ? c.completed
              ? c.estimated
                ? "Goal reached including estimates. "
                : "Goal reached. "
              : "Corrected time is below goal. "
            : "");
        holdEvent(c, note, excursion || goalChanged);
      } else ui.save("long", c);
    } catch (e) {
      if (!current()) return;
      failures++;
      log("Probe history · " + String(e));
      if (c.slow && c.checkMinutes && !h.retry)
        holdEvent(
          c,
          "Probe log unavailable. Returning to frequent reads.",
          true,
        );
      h.retry = true;
      if (e instanceof BluetoothTimeout)
        historyCooldown.set(c, Date.now() + 60000);
      ui.save("long", c);
      if (e instanceof BluetoothTimeout) throw e;
    }
  };
}
function prepareTarget() {
  return interrupted?.target ?? (long.selected ? long.target : target);
}
field("prepProbe").onclick = () => {
  const t = prepareTarget();
  if (!connected || job || !Number.isFinite(t) || t <= 0 || t > 102.3) return;
  predictionBlocked = false;
  power?.ensureOn();
  prepared = Math.round(t * 10);
  predictionNote("Preparing probe at " + scale.format(t) + " · Nano unchanged");
  render();
};
field("clearProbe").onclick = () => {
  if (job) return;
  predictionBlocked = false;
  prepared = 0;
  predictionNote("Checking probe before restoring prediction");
  render();
};

async function connect(
  isProbe: boolean,
  known?: BluetoothDevice,
  delay = 1000,
  confirmedScale?: NanoClient["bathScale"],
  attempt: ProbeAttempt = isProbe && input("notifyProbe").checked
    ? "notify"
    : "direct",
  recalled = false,
  recovering = false,
) {
  let release: (() => void) | undefined;
  const id = isProbe ? "probe" : "nano";
  input(id).disabled = true;
  badge(isProbe, "Pairing");
  progress(isProbe, known ? "Reconnecting" : "Select device");
  if (isProbe) {
    field("retryProbe").hidden = true;
    log("Probe connection mode · " + attempt);
    if (!known) input("notifyProbe").checked = false;
  }
  let opened = false;
  let d = known,
    disconnected = false;
  let probeStep = "",
    probeReady = false,
    newSamples = 0;
  let transport: "read" | "notify" | undefined;
  function recoveryPath(): ProbeAttempt {
    if (!transport) return attempt;
    if (transport === "notify") return "direct";
    return recovering && newSamples < 2 ? "notify" : "direct";
  }
  const stage = (s: string) => {
    if (isProbe && !disconnected && stageLabel(s)) {
      probeStep = s;
      bt.stage(stageLabel(s));
    }
    if (isProbe && !disconnected) {
      if (s === "Reading status" || s.startsWith("Retrying direct"))
        transport = "read";
      if (s === "Enabling probe notifications") {
        transport = "notify";
        bt.attempt("notify");
      }
    }
    if (!disconnected) progress(isProbe, s);
  };
  function queueRecovery(next: ProbeAttempt, reason: string) {
    const path = next === "notify" ? "notifications" : "direct read";
    const cancel = field("cancelProbeRetry");
    cancel.hidden = false;
    let cancelled = false;
    cancel.onclick = () => {
      cancelled = true;
      cancel.hidden = true;
      resetButton(true);
      progress(true, "Retry stopped. Connect the probe to try again.");
      render();
    };
    waitForProbe(
      performance.now() + probeCooldownMs,
      reason + " · next " + path,
      () => {
        cancel.hidden = true;
        void connect(true, d, probeCooldownMs, undefined, next, false, true);
      },
      () => cancelled,
    );
  }
  function lost() {
    if (disconnected) return;
    release?.();
    guide.interrupt("Disconnected.");
    if (!isProbe) {
      clearScale();
      bench?.abort();
      motor = undefined;
      show("remaining", "");
    }
    disconnected = true;
    if (isProbe) {
      markReleased(d);
      if (ownedPrediction(probeId))
        predictionNote("Probe disconnected · target verification pending");
      if (!probeReady) bt.stage("Failed");
      bt.link(false);
      if (job?.hold && job.hold.estimate === undefined)
        job.hold.breakInterval(Date.now());
      connected = false;
      latest = undefined;
      core = undefined;
    } else {
      if (control) confirmedScale = control.nano.bathScale;
      if (job && !sleepRecovery()) pauseFlow("Connection lost", false);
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
    if (isProbe) {
      // Discovery is shared by reads and notifications. Keep the planned
      // transport until we actually reach the status characteristic. Cached
      // first reads don't prove that a new stream is healthy.
      const next = recoveryPath();
      const reason = probeReady
        ? "Lost the status stream"
        : "Disconnected during " + (stageLabel(probeStep) || "setup");
      queueRecovery(next, reason);
      render();
      return;
    }
    progress(false, "Disconnected · retrying");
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
    if (
      d &&
      d.id === (isProbe ? deviceId : probeId) &&
      (isProbe
        ? control || input("nano").disabled
        : connected || input("probe").disabled)
    )
      throw Error(
        "That device belongs to the other connection. Select the " +
          (isProbe ? "probe." : "Nano."),
      );
    if (
      d &&
      (interrupted || job?.hold) &&
      d.id !==
        (isProbe
          ? (interrupted ?? job?.hold?.data)?.probe
          : (interrupted ?? job?.hold?.data)?.nano)
    )
      throw Error("Reconnect the original long cook devices.");
    if (isProbe && d) {
      if (interrupted?.probe === d.id) recovering = true;
      if (job && !job.cal && probeId !== d.id)
        throw Error("Reconnect the original probe to keep the locked core.");
      if (probeId === d.id && !job && predictionBlocked)
        predictionBlocked = false;
      if (probeId !== d.id) {
        lastProbeFrame = undefined;
        lastFull = undefined;
        instant = false;
        prepared = undefined;
        predictionBlocked = false;
        predictionNote(
          ownedPrediction(d.id)
            ? "Previous app prediction · restore when finished"
            : "",
        );
        tracker = new CoreTracker();
      }
      probeId = d.id;
      if (!known || recalled) power = setupPower(d.id);
    }
    if (!isProbe && d) {
      if (
        (stopPending && ui.get("stopPending", "") !== d.id) ||
        (recover && ui.get("device", "") !== d.id)
      )
        throw Error("Reconnect the original Nano. No writes sent.");
      deviceId = d.id;
    }
    if (d) release = await claimDevice(d.id);
    if (isProbe && d) {
      const until = released.get(d.id) ?? 0;
      if (until > performance.now())
        await new Promise<void>((resolve) =>
          waitForProbe(until, "Reconnecting", resolve),
        );
      released.delete(d.id);
    }
    if (
      d &&
      !isProbe &&
      recover &&
      !ui.get("pending", null) &&
      !ui.get("active", null)
    ) {
      throw Error(
        "The interrupted session was cleared in another tab. Reload before connecting.",
      );
    }
    opened = true;
    d?.addEventListener("gattserverdisconnected", lost, { once: true });
    if (isProbe) {
      let waitingForChange = false;
      if (d) bt.select(d);
      bt.attempt(attempt);
      if (d)
        await connectProbe(
          d,
          (b) => {
            if (disconnected) return;
            if (b.length >= 30) {
              const status = probe(b);
              instant = status.mode === 1;
              // A tip-only packet contains placeholders for T2–T8. Never
              // credit it or erase a recent, still-valid full reading.
              if (instant && latest?.mode === 0) {
                if (Date.now() - last >= 10000) badge(true, "Tip only");
                render();
                return;
              }
              const repeatedFull =
                status.mode === 0 && lastFull === status.newest;
              // A new GATT connection can return the previous measurement.
              if (repeatedFull || sameProbeSample(lastProbeFrame, b)) {
                if (probeReady && !waitingForChange) return;
                waitingForChange = true;
                badge(true, "Stale");
                log(
                  "Probe duplicate after reconnect · waiting for a new measurement",
                );
                return;
              }
              if (waitingForChange) {
                waitingForChange = false;
                progress(true, "");
              }
              if (!status.mode) lastFull = status.newest;
              lastProbeFrame = b.slice();
              newSamples++;
            }
            sample(b);
          },
          stage,
          lost,
          attempt,
          bt.read,
          (signal) => manageProbe(d!, signal),
          probeDelay,
        );
      else sample(sim.sample());
      if (disconnected) return;
      directProbe = transport === "read";
      connected = true;
      probeReady = true;
      bt.stage("Ready");
      bt.link(true);
      progress(
        true,
        waitingForChange
          ? "Connected · last reading repeated. Waiting for a new measurement before using it."
          : "",
      );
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
                if (job?.cal) void stop();
                else if (job) pauseFlow("Unit change", true);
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
    if (d) ui.save(isProbe ? "lastProbe" : "lastNano", d.id);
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
        release?.();
      }
      if (isProbe) {
        bt.link(false);
        power?.disconnect();
        markReleased(d);
        if (ownedPrediction(probeId))
          predictionNote(
            "Probe prediction may still be set. Reconnect to restore it.",
          );
        bt.finish("Disconnected");
        if (job?.hold && job.hold.estimate === undefined)
          job.hold.breakInterval(Date.now());
        connected = false;
        latest = undefined;
        core = undefined;
        last = 0;
        show("sensor", "");
      } else {
        control?.cancel();
        control = undefined;
        motor = undefined;
        ready = false;
        water = actual = undefined;
        running(false);
      }
      resetButton(isProbe);
      render();
    };
  } catch (e) {
    if (disconnected) return;
    if (isProbe) {
      bt.stage("Failed");
      if (bt.armed) bt.finish("Selection cancelled");
      else
        bt.attempt(
          e instanceof BluetoothTimeout ? e.message : "Connection failed",
        );
    }
    d?.removeEventListener("gattserverdisconnected", lost);
    if (opened) d?.gatt?.disconnect();
    if (opened && isProbe) markReleased(d);
    release?.();
    const readTimeout =
      isProbe &&
      e instanceof BluetoothTimeout &&
      e.stage === "Probe status read";
    if (
      isProbe &&
      recovering &&
      opened &&
      d &&
      !(
        e instanceof DOMException &&
        (["SecurityError", "NotAllowedError"].includes(e.name) ||
          (e.name === "NotSupportedError" &&
            !/GATT Error Unknown/i.test(e.message)))
      )
    ) {
      disconnected = true;
      badge(true, "Retrying");
      queueRecovery(
        recoveryPath(),
        (stageLabel(probeStep) || "Probe setup") + " failed · " + String(e),
      );
      return;
    }
    if (readTimeout && d && attempt !== "notify") {
      // Web Bluetooth cannot cancel an outstanding read. Start over on a
      // fresh connection to the selected probe, without reopening the picker.
      disconnected = true;
      badge(true, "Retrying");
      const next = attempt === "retry" ? "notify" : "retry";
      waitForProbe(
        performance.now() + probeCooldownMs,
        next === "retry"
          ? "Status read timed out · retrying"
          : "Direct reads timed out · trying notifications",
        () => void connect(true, d, 1000, undefined, next),
      );
      return;
    }
    // A selected thermometer can fail before Chrome opens the status
    // channel. Retry a transient setup failure once without another picker.
    if (
      isProbe &&
      opened &&
      d &&
      (!known || (recalled && delay === 1000)) &&
      attempt === "direct" &&
      [
        "Connecting",
        "Finding service",
        "Finding status",
        "Reading status",
      ].includes(probeStep) &&
      (e instanceof BluetoothTimeout ||
        (e instanceof DOMException && e.name === "NetworkError"))
    ) {
      disconnected = true;
      badge(true, "Retrying");
      waitForProbe(
        performance.now() + probeCooldownMs,
        stageLabel(probeStep) + " failed · retrying the same probe",
        () => void connect(true, d, probeCooldownMs, undefined, "direct", true),
      );
      return;
    }
    const retrying =
      !recovering &&
      known &&
      opened &&
      !recalled &&
      attempt === "direct" &&
      !readTimeout;
    if (retrying) lost();
    else if (!disconnected) {
      disconnected = true;
      resetButton(isProbe);
    }
    if (isProbe && opened && d && !retrying) {
      field("retryProbe").hidden = false;
      field("retryProbe").onclick = () => {
        if (!connected && !input("probe").disabled)
          void connect(true, d, 1000, undefined, "direct", true);
      };
      progress(
        true,
        (stageLabel(probeStep) || "Setup") +
          " · " +
          String(e) +
          ". " +
          probeAdvice(probeStep),
      );
    } else
      progress(
        isProbe,
        String(e) +
          (retrying
            ? " · retrying in " +
              (isProbe ? probeCooldownMs : delay) / 1000 +
              " s"
            : " · tap Connect to retry"),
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
  if (
    !c ||
    !ready ||
    stopPending ||
    pauseReason ||
    c.fault ||
    c.nano.needsScale ||
    busy ||
    stopping ||
    job ||
    recover ||
    restoring ||
    guide.inProgress() ||
    document.hidden ||
    input(id).disabled
  )
    return;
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
  if (Date.now() - bathAt > 15000) {
    void poll();
    warn("Reading expired. Check the refreshed bath before retrying.");
    return;
  }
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
    showArchivedHistory();
    redrawComparison?.();
    edit();
    render();
    plot(f);
  };
input("target").oninput = () => {
  const v = input("target").valueAsNumber;
  target = scale.toC(v);
  render();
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
    render();
  };
el("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    show("copy", "Copied");
  } catch {
    show("copy", "Use Save log");
  }
};
field("shareFrames").onclick = async () =>
  show("info", await shareText("sous-speed.txt", lines.join("\n")));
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
// Only unobserved screen-off intervals are eligible for probe-only credit.
function captureSleep(c: Checkpoint, now: number, close = false) {
  const start = c.sleepAt;
  if (start === undefined) return;
  if (now <= start) {
    if (close) delete c.sleepAt;
    return;
  }
  if (
    now - start > 15000 ||
    (close && (!c.slow || c.sleepWindows?.at(-1)?.[1] === start))
  ) {
    const windows = (c.sleepWindows ??= []);
    const last = windows.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], now);
    else windows.push([start, now]);
    if (job?.hold?.data === c) job.hold.breakInterval(now);
    c.sleepAt = now;
  }
  if (close) delete c.sleepAt;
}
function sleepRecovery() {
  const clock = job?.hold;
  if (
    !clock?.data.slow ||
    !(document.hidden || clock.waitingSince !== undefined)
  )
    return false;
  clock.breakInterval(Date.now());
  clock.status = "Waiting for fresh Nano readings";
  return true;
}
document.onvisibilitychange = () => {
  if (document.hidden) {
    guide.interrupt("Page hidden.");
    if (bench || job?.cal) {
      log("App Stop requested · page hidden");
      void stop();
    }
    if (job?.hold) {
      const c = job.hold.data;
      job.hold.waitingSince = undefined;
      c.sleepAt ??= Date.now();
      ui.save("long", c);
      if (c.slow) return;
    }
    control?.cancel();
    if (job) pauseFlow("Page hidden", true);
  } else {
    const c = job?.hold?.data ?? interrupted;
    if (c?.sleepAt !== undefined) {
      const now = Date.now();
      captureSleep(c, now, !job?.hold);
      if (job?.hold) {
        c.sleepAt ??= now;
        job.hold.waitingSince = now;
        job.hold.breakInterval(now);
        void poll();
      }
      ui.save("long", c);
    }
    void lock();
    render();
  }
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
  preheatSensors?: number[];
  hold?: HoldClock;

  cal: string;
};
let job: Job | undefined;
function validTarget(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= celsius(180);
}
let invalidSession = false;
function storedSetup(key: string) {
  const cfg = ui.get<Setup | null>(key, null);
  if (cfg === null) return null;
  if (
    validTarget(cfg.target) &&
    Number.isFinite(cfg.cooling) &&
    Number.isFinite(cfg.boost) &&
    cfg.boost >= 0 &&
    cfg.boost <= 25 &&
    (!cfg.calibration || cfg.target === celsius(120))
  )
    return cfg;
  invalidSession = true;
  return null;
}
function storedLock() {
  const lock = ui.get<{ probeId: string; index: number } | null>(
    "coreLock",
    null,
  );
  if (
    lock === null ||
    (typeof lock.probeId === "string" &&
      Number.isInteger(lock.index) &&
      lock.index >= 0 &&
      lock.index < 6)
  )
    return lock;
  return { probeId: "", index: -1 };
}
let stopPending = ui.get<string | null>("stopPending", null) !== null;
let recover = stopPending ? null : storedSetup("pending");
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
let interrupted: Checkpoint | undefined;
let lastCheckpoint = 0,
  lastAlert = 0,
  lowReported = false;
function holdEvent(c: Checkpoint, message: string, alarm = false) {
  c.events.push(new Date().toLocaleString() + " · " + message);
  if (c.events.length > 100) c.events.shift();
  ui.save("long", c);
  alerts = message;
  logRow("Long cook");
  if (alarm) {
    lastAlert = Date.now();
    warn(message);
  }
}
function persist(cfg: Setup | null) {
  recover = cfg;
  ui.save("pending", cfg);
}
function observe(p: ReturnType<typeof probe>, now: number) {
  latest = p;
  if (job && !job.cal && !job.hold && now - tracker.at >= 30000)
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
    if (j.hold) {
      j.hold.breakInterval(now);
      holdEvent(
        j.hold.data,
        "Core shifted. Check that the locked sensor is still in the meat.",
        true,
      );
      return usable;
    }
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
    job?.hold ? "Long cook" : job?.cal ? "Calibration" : "Automatic",
    t && t.reportedCore <= 5 ? t.reportedCore + 1 : "",
    t?.meatCount,
    t?.mode,
    t?.prediction,
    t ? tracker.reason : "No fresh packet",
    job?.feedback.fit?.source,
    job?.feedback.fit?.good,
    job?.locked === undefined ? "" : job.locked + 1,
    job && !job.cal && !job.hold && field("thickness").value
      ? field("thickness").valueAsNumber * 25.4
      : undefined,
    job?.hold ? job.hold.data.verified / 1000 : undefined,
    job?.hold?.data.hours,
    job?.hold ? (job.hold.data.estimated ?? 0) / 1000 : undefined,
    job?.hold?.estimate,
    job?.hold ? (job.hold.data.probeOnly ?? 0) / 1000 : undefined,
    job?.cfg.target,
    job?.cfg.cooling,
    job?.feedback.forecast?.peak,
    job?.feedback.forecast?.band,
    job?.feedback.early ? job.feedback.heating * 108 : undefined,
  ]);
  sent = undefined;
  alerts = "";
}
function exportHistory(c?: Checkpoint) {
  if (c?.history?.samples.length)
    ui.download("probe-history-" + c.started + ".csv", historyCsv(c));
}
field("holdExport").onclick = () =>
  exportHistory(job?.hold?.data ?? interrupted);
function showArchivedHistory() {
  const c = ui.get<Checkpoint | null>("latestProbeHistory", null);
  const available =
    c &&
    validCheckpoint(c) &&
    c.history &&
    validHistory(c.history) &&
    c.history.samples.length;
  field("pastRecovery").hidden = !available;
  renderComparison("pastComparison", available ? c : undefined, scale);
  field("pastRecovery").onclick = () => {
    if (available) exportHistory(c);
  };
}
showArchivedHistory();
function endSession(reason: string) {
  if (!job?.cal) power?.restore();
  if (!mock && (ownedPrediction(probeId) || prepared)) {
    prepared = 0;
    predictionBlocked = false;
    predictionNote(
      connected
        ? "Checking probe prediction"
        : "Reconnect probe to verify prediction restoration",
    );
  }
  if (job?.hold || interrupted) {
    const c = job?.hold?.data ?? interrupted;
    if (c?.history?.samples.length) {
      ui.save("latestProbeHistory", {
        ...c,
        history: { ...c.history, trace: undefined },
        nano: "",
        probe: "",
        events: [],
      });
      showArchivedHistory();
    }
    ui.save("long", null);
    interrupted = undefined;
    lastAlert = 0;
  }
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
function override(
  message = "Nano setpoint changed manually. Confirm before continuing.",
) {
  if (job) {
    pauseFlow(message, false);
    persist(null);
    ui.save("active", null);
  }
}
function pauseFlow(reason: string, lower: boolean) {
  const j = job;
  if (!j) return;
  control?.cancel();
  trajectory([]);
  if (j.hold) {
    if (reason !== "Page hidden") captureSleep(j.hold.data, Date.now(), true);
    interrupted = j.hold.data;
    pauseReason = reason;
    holdEvent(interrupted, reason + " · Monitoring paused", true);
    ui.end();
    job = undefined;
    render();
    return;
  }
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
  if (steakProfile()) {
    field("preset").value = "standard";
    field("thickness").value = "";
    field("boost").value = "10";
  }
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
  else if (pauseReason)
    issues.push("Tap Stop to clear the paused session first.");
  else if (guide.inProgress())
    issues.push("Finish or cancel the hardware check in progress.");
  else if (stopPending)
    issues.push("Stop unconfirmed. Check the Nano and retry Stop.");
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
  field("reconnect").hidden =
    !rememberedPair ||
    !!control ||
    connected ||
    input("nano").disabled ||
    input("probe").disabled;
  renderDiagram();
  const j = job,
    cfg = j?.cfg ?? config(),
    pot = field("pot").value;
  const steak = steakProfile();
  food.render(scale, target);
  const chicken = food.current().protein === "Chicken";
  const matched = !!pot && (!steak || matchingBath());
  field("recipe").hidden = !!j || !!pauseReason || !!recover;
  field("tracking").hidden = !j || !!j.cal;
  field("autoSetup").hidden =
    !!j ||
    mock ||
    (eligible() && !!control && !control.nano.needsScale && connected);
  const next = !control
    ? "nano"
    : control.nano.needsScale
      ? "scaleCard"
      : !connected
        ? "probe"
        : !guide.complete()
          ? "wizard"
          : !pot && Object.keys(ui.pots).length && !steak
            ? "pot"
            : "cooldown";
  field("goChecks").dataset.next = next;
  field("goChecks").disabled =
    (next === "nano" || next === "probe") && field(next).disabled;
  show(
    "goChecks",
    field("goChecks").disabled
      ? "Connecting…"
      : {
          nano: "Connect cooker",
          scaleCard: "Match Nano display",
          probe: "Connect probe",
          wizard: "Continue hardware checks",
          pot: "Choose saved pot",
          cooldown: "Calibrate pot",
        }[next],
  );
  show(
    "modeInfo",
    j?.cal
      ? "Pot calibration active."
      : j
        ? food.current().name +
          " · Target " +
          scale.format(j.cfg.target) +
          " · Nano " +
          (actual === undefined ? "—" : scale.format(actual))
        : "Keep this page visible. Stay nearby while the app adjusts the Nano.",
  );
  const missing = [];
  if (next === "nano") missing.push("Connect the Nano to check the bath.");
  if (next === "probe")
    missing.push("Connect the thermometer to check the core.");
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

  const blocked = busy || stopping || stopPending || restoring || !!recover;
  const good =
    ready &&
    !!control &&
    !control.fault &&
    !control.nano.needsScale &&
    !blocked &&
    !guide.inProgress() &&
    Date.now() - bathAt <= 15000;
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
  const reason = pauseReason
    ? "Resume at target or tap Stop to reset before a new cook."
    : chicken && cfg.target < celsius(165)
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
                : since || motor !== 0
                  ? "Wait for an idle Nano before starting automatic control."
                  : tracker.value! >= cfg.target
                    ? "Core already at or above target. Check probe placement and target."
                    : "";
  show(
    "limits",
    j
      ? ""
      : !Number.isFinite(target)
        ? reason
        : (pot || (steak && mock)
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
    boost === 0
      ? "Constant"
      : boost <= 4
        ? "Gentle"
        : boost === 8
          ? "Moderate"
          : boost === 10
            ? "Default"
            : boost === 18
              ? "Fastest"
              : boost < 10
                ? "More even"
                : boost <= 12
                  ? "Balanced"
                  : "Faster";
  const reference = mock && steak;
  const bath = reference ? undefined : ui.pots[pot];
  const paired =
    bath &&
    Object.values(ui.pots).find(
      (b) =>
        b.container === bath.container &&
        b.litres === bath.litres &&
        b.lid === bath.lid &&
        b.sleeve === bath.sleeve &&
        b.fan !== bath.fan,
    );
  renderPreview(
    !long.selected &&
      !field("cook").hidden &&
      !field("recipe").hidden &&
      configured &&
      cfg.target > celsius(41) &&
      (!chicken || cfg.target >= celsius(165)) &&
      (!steak || mock || !!matchingBath())
      ? {
          cfg,
          bath,
          paired,
          reference,
          inch: field("thickness").valueAsNumber || 1.5,
          litres: field("litres").valueAsNumber,
          unit: !mock && control?.nano.unit === 0 ? "C" : "F",
        }
      : undefined,
    scale,
  );
  const activeSlider = !!cfg.boost && !j?.cal;
  const requested = cfg.target + cfg.boost / 1.8;
  show("balance", activeSlider ? balance : j?.cal ? "Calibrating" : "Constant");
  show(
    "outerGoal",
    !j?.cal && Number.isFinite(target) ? scale.format(evenLimit(cfg)) : "—",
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
      : !cfg.boost
        ? "Constant bath at the center target. No boost or ramp."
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
  field("begin").hidden = !!j || !!pauseReason || !!recover;
  if (!reason) field("begin").dataset.summary = scale.format(cfg.target);
  else delete field("begin").dataset.summary;
  field("dial").hidden = !mock || !j || !!j.cal;
  field("dial").disabled = blocked;
  field("insert").hidden = !j || !!j.cal || j.stage !== "Preheat";
  const hasChannel = renderCore(j);
  const tooHot =
    j && latest && latest.t[j.preferred ?? latest.core] >= j.cfg.target;
  field("insert").disabled =
    !!tooHot ||
    !hasChannel ||
    !fresh ||
    !good ||
    !since ||
    water === undefined ||
    !j ||
    water - j.set > 0.4;
  const early =
    j?.stage === "Preheat" && water !== undefined && water < j.set - 0.4;
  if (early && !j.cal && hasChannel && latest)
    show(
      "insert",
      "Already in bath · Lock T" + ((j.preferred ?? latest.core) + 1),
    );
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
    field(id).disabled = !!j || blocked || !!pauseReason;

  if (pot) field("litres").disabled = true;
  if (steak && !field("cook").hidden)
    for (const id of ["target", "minus", "plus", "litres", "thickness"])
      field(id).disabled = true;
  if (j || blocked || guide.inProgress() || pauseReason)
    for (const id of ["apply", "start", "timer", "check"])
      field(id).disabled = true;
  if (!(target >= 0 && target <= celsius(180))) {
    field("apply").disabled = field("start").disabled = true;
  }
  renderCooldown();
  guide.refresh();
  field("resume").hidden = !pauseReason && !recover && !stopPending;
  show(
    "resume",
    stopPending
      ? "Stop unconfirmed. Check the original Nano and retry Stop."
      : (pauseReason || "Interrupted session") +
          (recover
            ? " · Reconnect the same Nano to restore " +
              temp(recover.target) +
              unit() +
              ". Check its physical controls."
            : " · Control paused. Check the cooker. Resume at target only, or stop to reset."),
  );
  field("resumeButton").hidden =
    !!interrupted ||
    !pauseReason ||
    !!recover ||
    resumeTarget === null ||
    !eligible() ||
    deviceId !== ui.get("device", "");
  const savedLock = storedLock();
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
  if (interrupted)
    show(
      "resume",
      pauseReason + " · Long cook paused. Review the gap in Cook.",
    );
  renderLong();
  if (j && !j.cal && !j.hold) {
    show("liveBath", temp(water) + unit());
    show("liveCore", temp(core) + unit());
    let guide =
      j.stage === "Preheat"
        ? field("insert").disabled
          ? tooHot
            ? "Selected core is already at or above target. Check placement before adding food."
            : water !== undefined && water > j.set + 0.4
              ? "Bath above setpoint. Wait for it to cool to " +
                scale.format(j.set) +
                " before adding food."
              : "Preheating. Wait for the bath and probe."
          : early
            ? j.preheatSensors
              ? "Already in the bath? Lock the core now. If we detect warming, we’ll lock it automatically."
              : "Already in the bath? Lock the core now to start tracking during heat-up."
            : "Bath ready. Add food and confirm below."
        : j.stage === "Hold"
          ? j.notice
            ? "Check the Nano and the bath temperature."
            : "Holding final setpoint. Turn off any fan and put the lid on."
          : j.feedback.early && water !== undefined && water < j.set - 0.4
            ? "Tracking during heat-up. " +
              (j.feedback.bathPoints.length >= 3
                ? "Forecast rise " +
                  scale.rate(j.feedback.heating * 108) +
                  " · "
                : "") +
              "Adjusting the bath ceiling as the core warms."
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
    const t = await c.apply(
      j.set,
      start,
      j.cfg,
      false,
      start ? undefined : actual,
    );
    if (job !== j || control !== c) return;
    sent = j.set;
    actual = t;
    j.lastWrite = Date.now();
    if (start) running(true);
    logRow(j.stage);
  } catch (e) {
    if (j === job) {
      if (e instanceof Override) override(e.message);
      else pauseFlow(String(e), true);
    }
  } finally {
    busy = false;
    render();
  }
}
function begin(cal = "", resume = false) {
  if (
    job ||
    recover ||
    stopPending ||
    !control ||
    busy ||
    stopping ||
    restoring ||
    !ready
  )
    return;
  renderFlow();
  if (
    control.fault ||
    control.nano.needsScale ||
    guide.inProgress() ||
    document.hidden ||
    (!cal && !resume && field("begin").disabled)
  )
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
          : "Start automatic control for " +
            food.current().protein +
            " · " +
            food.current().name +
            " in " +
            field("pot").value) +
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
          : ". Set probe prediction if unused. " +
            field("foodSafety").textContent) +
        " Stay nearby. If the page closes, the Nano may keep heating.",
    )
  )
    return;
  if (
    document.hidden ||
    Date.now() - bathAt > 15000 ||
    (!resume && (since || motor !== 0)) ||
    (!cal &&
      (!tracker.usable ||
        tracker.at !== last ||
        Date.now() - tracker.at >= 10000 ||
        !connected ||
        !latest))
  ) {
    void poll();
    warn("Readings changed or expired. Check the devices and confirm again.");
    return;
  }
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
    preheatSensors:
      !cal &&
      !resume &&
      latest &&
      water !== undefined &&
      latest.t[7] < water - 10
        ? latest.t.slice()
        : undefined,
    cal,
    feedback: session(),
    notice: "",
  };
  if (resume) {
    const saved = storedLock();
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
  if (!cal) {
    prepared = undefined;
    ui.save("selected2", field("pot").value);
    if (!resume)
      ui.save("recipe", {
        cut: cfg.cut,
        target: cfg.target,
        boost: cfg.boost,
        steak: cfg.steak,
        thickness: field("thickness").value,
      });
    requestAnimationFrame(() =>
      field("cook").scrollIntoView({ block: "start" }),
    );
  }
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
function startTracking(j: Job, automatic: boolean) {
  if (
    j !== job ||
    j.cal ||
    j.hold ||
    j.stage !== "Preheat" ||
    !latest ||
    latest.mode ||
    !latest.prediction ||
    !since ||
    !ready ||
    !control ||
    control.fault ||
    control.nano.needsScale ||
    busy ||
    stopping ||
    document.hidden ||
    water === undefined ||
    Date.now() - bathAt > 15000 ||
    water > j.set + 0.4
  )
    return false;
  const index = j.preferred ?? latest.core;
  if (latest.t[index] >= j.cfg.target || !lockCore(j, index)) return false;
  j.feedback = session(automatic || water < j.set - 0.4);
  j.stage = j.set > j.cfg.target ? "Boost" : "Hold";
  trackingAt = Date.now();
  if (automatic) {
    alerts =
      "Early immersion detected. Tracking T" +
      (index + 1) +
      " while the bath heats.";
    navigator.vibrate?.(200);
  }
  logRow(automatic ? "Early immersion" : "Core locked");
  render();
  return true;
}
function tick() {
  const j = job;
  if (!j) return;
  const now = Date.now();
  if (j.hold) {
    tickHold(j.hold, now);
    return;
  }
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
          const saved = ui.record(j.cal, {
            ...curveFit,
            container: field("container").value,
            litres: field("volume").valueAsNumber,
            lid: field("lid").checked,
            sleeve: field("sleeve").checked,
            fan: field("fan").checked,
          });
          cooldownResult =
            (saved ? "Saved " : "Could not save ") +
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
    j.stage === "Preheat" &&
    !busy &&
    !reading &&
    ready &&
    latest &&
    water !== undefined &&
    j.preheatSensors &&
    tracker.usable &&
    tracker.at === last &&
    now - last < 10000 &&
    !latest.mode &&
    earlyImmersion(
      j.preheatSensors,
      latest.t,
      j.preferred ?? latest.core,
      water,
    )
  ) {
    if (!startTracking(j, true)) {
      j.preheatSensors = undefined;
      if (j.set <= j.cfg.target) return;
      // If placement or the core is already unsafe, do not leave boost on.
      j.set = j.cfg.target;
      j.notice =
        "Could not lock the warming probe. Check placement. Final target only.";
      alerts = j.notice;
      logRow("Early immersion");
      void write(j);
      return;
    }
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
function holdPin() {
  const value = field("holdSensor").value;
  const selected =
    interrupted?.sensor ??
    job?.locked ??
    (value === "" ? latest?.core : Number(value));
  return latest && selected !== undefined && selected >= 0
    ? coreIndex(latest.t, latest.meatCount, selected)
    : -1;
}
function renderLong() {
  const pin = holdPin();
  const now = Date.now();
  const fresh =
    connected &&
    !!latest &&
    tracker.usable &&
    tracker.at === last &&
    now - last < 10000 &&
    pin >= 0;
  return long.render(scale, job?.hold, interrupted, {
    busy: !!(
      busy ||
      stopping ||
      recover ||
      restoring ||
      stopPending ||
      job ||
      guide.inProgress() ||
      document.hidden
    ),
    blocked: !!(job || recover || pauseReason || stopPending || busy),
    good:
      !!control &&
      ready &&
      !control.fault &&
      !control.nano.needsScale &&
      water !== undefined &&
      now - bathAt <= 15000,
    matching:
      !interrupted ||
      ((!control || deviceId === interrupted.nano) &&
        (!connected || probeId === interrupted.probe)),
    fresh,
    scheduledMs: checkInterval(),
    lastAt: last,
    water,
    core: fresh ? latest!.t[pin] : undefined,
    choice: pin,
    motor,
    running: !!since,
    actual,
    low: !!latest?.low,
    reason: pauseReason,
    awake: !!wake,
  });
}
function anchorHold(clock: HoldClock) {
  if (
    !latest ||
    water === undefined ||
    latest.core !== clock.data.sensor ||
    !tracker.usable ||
    tracker.at !== last
  )
    return;
  clock.model.observe({
    time: last / 1000,
    bath: water,
    t: latest.t,
    locked: clock.data.sensor,
    meatCount: latest.meatCount,
  });
}
function tickHold(clock: HoldClock, now: number) {
  if (busy) return;
  const c = clock.data;
  const missing = !connected || !latest || now - last >= 10000;
  // Model only a missing stream. Live invalid placement or sensor errors
  // still require inspection, even if the Nano remains healthy.
  const usable =
    !missing &&
    tracker.usable &&
    tracker.at === last &&
    latest?.core === c.sensor;
  const issue = guard(
    clock.invalidFor(now, !missing && !usable),
    0,
    document.hidden && !c.slow,
  );
  if (c.slow && c.sleepAt !== undefined) {
    captureSleep(c, now);
    const waiting = clock.waitingSince;
    if (
      !control?.fault &&
      !issue &&
      (!ready ||
        !control ||
        water === undefined ||
        now - bathAt > 15000 ||
        (waiting !== undefined && bathAt < waiting))
    ) {
      if (document.hidden || (waiting !== undefined && now - waiting < 60000)) {
        clock.status = "Waiting for fresh Nano readings";
        return;
      }
      pauseFlow("Could not verify the Nano after screen sleep", false);
      return;
    }
    if (!document.hidden) {
      captureSleep(c, now, true);
      clock.waitingSince = undefined;
    }
  }
  if (
    issue ||
    now - bathAt > 15000 ||
    bathAt > now ||
    water === undefined ||
    !Number.isFinite(water) ||
    !control ||
    control.fault ||
    !ready ||
    !since
  ) {
    pauseFlow(issue || "Lost verified Nano readings", false);
    return;
  }
  // Wait for the first post-start poll before crediting time.
  if (bathAt <= job!.lastWrite) return;
  if (!motor || motor < 0 || !Number.isFinite(actual)) {
    pauseFlow("Check motor and bath setpoint", false);
    return;
  }
  if (c.slow && document.hidden) c.sleepAt = now;
  if (usable) anchorHold(clock);
  const events = clock.monitor(
    {
      now,
      coreAt: tracker.at,
      bathAt,
      bath: water,
      core: usable ? tracker.value : undefined,
      sensors: usable ? latest?.t : undefined,
    },
    missing,
    !!checkInterval(),
  );
  for (const event of events) holdEvent(c, event.message, event.alarm);
  if (latest?.low && !lowReported) {
    lowReported = true;
    holdEvent(c, "Probe battery low. Monitoring may stop.", true);
  }
  if (now - lastCheckpoint >= 10000) {
    lastCheckpoint = now;
    if (
      !ui.save("long", c) &&
      !c.events.some((e) => e.includes("Storage unavailable"))
    )
      holdEvent(
        c,
        "Storage unavailable. Keep this page open. Progress may be lost.",
        true,
      );
  }
  if (now - lastLogged >= 60000) {
    lastLogged = now;
    logRow(clock.status);
  }
}
function enableAlarm() {
  if (window.AudioContext) {
    audio ??= new AudioContext();
    void audio.resume();
  }
}
function startLong() {
  if (
    !long.selected ||
    !renderLong() ||
    job ||
    !control ||
    (!interrupted && pauseReason)
  )
    return;
  const t = interrupted?.target ?? long.target;
  const hours = interrupted?.hours ?? field("holdHours").valueAsNumber;
  const pin = holdPin();
  const running = !!since;
  if (
    !mock &&
    !confirm(
      (running
        ? "Monitor the running Nano at " + scale.format(actual!)
        : "Start the Nano at " + scale.format(t)) +
        ". Use " +
        scale.format(t) +
        " as the goal for " +
        hours +
        " hours on T" +
        (pin + 1) +
        "? Probe outages count as estimated time using the live bath. Set probe prediction if unused. The Nano will keep holding until stopped. Chrome may delay alerts during sleep. Check the water and remove any Nano timer.",
    )
  )
    return;
  if (!renderLong() || pin !== holdPin() || running !== !!since) {
    warn("Readings expired. Check the devices and try again.");
    return;
  }
  enableAlarm();
  const now = Date.now();
  const data: Checkpoint = interrupted ?? {
    target: t,
    hours,
    nano: deviceId,
    probe: probeId,
    sensor: pin,
    verified: 0,
    started: now,
    bathReady: false,
    reached: false,
    completed: false,
    events: [],
  };
  data.slow = field("holdSlow").checked;
  data.checkMinutes = Number(field("holdMinutes").value);
  captureSleep(data, now, true);
  const j: Job = {
    cfg: { target: t, boost: 0, cooling: 0, cut: "cross-cut-shank" },
    set: t,
    stage: "Hold",
    feedback: session(),
    start: now,
    lastStep: 0,
    lastWrite: now,
    notice: "",
    cal: "",
    hold: new HoldClock(data, now),
  };
  if (!lockCore(j, pin)) return;
  anchorHold(j.hold!);
  if (!interrupted && lastProbeFrame && !mock)
    trackHistory(data, lastProbeFrame, last);
  job = j;
  prepared = undefined;
  const resume = !!interrupted;
  interrupted = undefined;
  lowReported = false;
  lastCheckpoint = lastLogged = now;
  resumeTarget = null;
  pauseReason = "";
  ui.start(
    "Long cook · Cross-cut beef shank · " +
      scale.format(t) +
      " · " +
      hours +
      " h" +
      (resume ? " · Resumed" : ""),
  );
  holdEvent(
    data,
    resume
      ? "Monitoring resumed. Only recovered in-range intervals count toward the gap."
      : running
        ? "Monitoring running bath"
        : "Start requested",
  );
  if (data.slow) void wake?.release();
  else void lock();
  if (!running) void write(j, true);
  render();
  field("longPanel").scrollIntoView({ block: "start" });
}
field("holdMinutes").onchange = field("holdSlow").onchange = () => {
  const c = job?.hold?.data ?? interrupted;
  if (c) {
    if (!field("holdSlow").checked && c.sleepAt !== undefined) {
      captureSleep(c, Date.now(), true);
      if (job?.hold) job.hold.waitingSince = undefined;
    }
    c.slow = field("holdSlow").checked;
    c.checkMinutes = Number(field("holdMinutes").value);
    ui.save("long", c);
    if (job?.hold && c.slow) void wake?.release();
    else void lock();
  }
  render();
};
field("holdStart").onclick = startLong;
field("holdClear").onclick = () => {
  if (
    !interrupted ||
    job ||
    !confirm(
      "Archive this timer? This does not stop the Nano. Check the cooker before leaving.",
    )
  )
    return;
  endSession("Archived");
  render();
};
field("testAlert").onclick = async () => {
  enableAlarm();
  await audio?.resume().catch(() => {});
  warn("Test alarm. No commands sent.");
};
for (const name of ["speedMode", "longMode"])
  field(name).onclick = () => {
    if (field(name).disabled) return;
    long.showLong(name === "longMode");
    render();
  };

function setupFlow() {
  let manualTarget = 55,
    cookTarget = target;
  let manual = !document.querySelector<HTMLElement>(".control")!.hidden;
  document.addEventListener("pagechange", () => {
    const nowManual = !document.querySelector<HTMLElement>(".control")!.hidden;
    if (nowManual !== manual && !job && !recover && !pauseReason) {
      if (manual) {
        manualTarget = target;
        target = cookTarget;
      } else {
        cookTarget = target;
        target = manualTarget;
      }
      edit();
    }
    manual = nowManual;
    render();
    plot(f);
  });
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
  const active = stopPending ? null : storedSetup("active");
  const savedRecipe = ui.get<(Setup & { thickness?: string }) | null>(
    "recipe",
    null,
  );
  if (
    savedRecipe?.cut &&
    typeof savedRecipe.target === "number" &&
    savedRecipe.target >= 0 &&
    savedRecipe.target <= celsius(180) &&
    Number.isInteger(savedRecipe.boost) &&
    savedRecipe.boost >= 0 &&
    savedRecipe.boost <= 18
  ) {
    food.restore(savedRecipe.cut);
    if (food.current().id === savedRecipe.cut) {
      field("preset").value = savedRecipe.steak ? "steak" : "standard";
      field("boost").value = String(savedRecipe.boost);
      field("thickness").value = savedRecipe.thickness ?? "";
      target = savedRecipe.target;
    }
  }
  cookTarget = target;
  if (manual) target = manualTarget;
  const prior = active ?? (pauseReason ? storedSetup("resumeFood") : null);
  if (
    !prior ||
    prior.calibration ||
    resumeTarget !== prior.target ||
    !validTarget(resumeTarget)
  )
    resumeTarget = null;
  if (invalidSession) pauseReason = "Saved session unreadable. Check the Nano.";
  if (prior) {
    if (prior.calibration) resumeTarget = null;
    if (prior.cut) {
      food.restore(prior.cut);
      field("boost").value = String(prior.boost);
      if (prior.steak) {
        field("preset").value = "steak";
        field("thickness").value = "1.5";
        field("litres").value = "10";
      }
    }
    cookTarget = target = prior.target;
    if (active) {
      persist(active);
      pauseReason = "Interrupted session";
    }
    ui.tab("cook");
  }
  const saved = ui.get<Checkpoint | null>("long", null);
  if (!stopPending && !prior && !recover && saved && validCheckpoint(saved)) {
    if (saved.history && !validHistory(saved.history)) delete saved.history;
    interrupted = saved;
    field("holdSlow").checked = !!saved.slow;
    field("holdMinutes").value = String(
      saved.checkMinutes ?? (saved.slow ? 0 : 1),
    );
    captureSleep(saved, Date.now(), true);
    pauseReason = "Monitoring interrupted by reload";
    saved.events.push(new Date().toLocaleString() + " · " + pauseReason);
    long.showLong(true);
    ui.tab("cook");
  }
  field("resumeButton").onclick = () => {
    if (
      resumeTarget !== null &&
      !field("resumeButton").disabled &&
      !field("resumeButton").hidden
    ) {
      ui.tab("cook");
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
    const next = field("goChecks").dataset.next!;
    if (next === "nano" || next === "probe") {
      field(next).click();
      return;
    }
    if (next === "wizard" || next === "cooldown") ui.tab("cal");
    el(next).scrollIntoView({ block: "center" });
    if (next === "pot") field(next).focus();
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
    renderFlow();
    if (job && !field("insert").disabled && startTracking(job, false)) tick();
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
    const deadline = Date.now() + 15000;
    while (reading && !task.signal.aborted && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 100));
    if (
      task.signal.aborted ||
      reading ||
      control !== c ||
      !ready ||
      since ||
      c.fault ||
      stopping ||
      document.hidden ||
      c.nano.needsScale
    )
      throw Error("Wait for a verified idle Nano and retry.");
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
    blocked: !!(
      job ||
      busy ||
      stopping ||
      stopPending ||
      pauseReason ||
      recover ||
      restoring
    ),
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
void loadPair();
edit();
if (mock) {
  const params = new URLSearchParams(location.search);
  if (params.get("long") === "1" && !pauseReason && !recover && !stopPending) {
    long.showLong(true);
    ui.tab("cook");
    requestAnimationFrame(() =>
      field("cookModes").scrollIntoView({ block: "start" }),
    );
  }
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
  if (
    params.get("preview") === "1" &&
    !recover &&
    !pauseReason &&
    !stopPending
  ) {
    ui.tab("cook");
    field("preset").value = "steak";
    field("preset").dispatchEvent(new Event("change", { bubbles: true }));
    requestAnimationFrame(() =>
      field("tradeoff").scrollIntoView({ block: "start" }),
    );
  }
  void connect(false);
  void connect(true);
}
if (
  new URLSearchParams(location.search).get("diagnostics") === "1" &&
  !pauseReason &&
  !recover &&
  !stopPending
) {
  ui.tab("cal");
  field("btLab").setAttribute("open", "");
  requestAnimationFrame(() =>
    field("btLab").scrollIntoView({ block: "start" }),
  );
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
    if (connected) {
      const packet = sim.sample();
      sample(packet);
      bt.demo(packet);
    }
  }
  bt.expireSignal();
  if (connected && (!last || Date.now() - last > 10000)) {
    core = undefined;
    badge(
      true,
      checkInterval() ? "Between checks" : instant ? "Tip only" : "Stale",
    );
  }
  if ((ready || water !== undefined) && Date.now() - bathAt > 15000) {
    ready = false;
    water = undefined;
    badge(false, "Stale");
  }
  if (slowHold() && (document.hidden || Math.floor(Date.now() / 1000) % 5))
    return;
  render();
  plot(f, water, core, actual);
}, 1000);
setInterval(() => {
  if (lastAlert && dialog.open && Date.now() - lastAlert >= 30000) {
    lastAlert = Date.now();
    ring();
  }
  if (!dialog.open) lastAlert = 0;
  if ((guide.keepAwake() || job?.hold || bt.running) && !wake) void lock();
  else if (!bt.running && !guide.keepAwake() && !since && !job && wake)
    void wake.release();
  tick();
}, 1000);
setInterval(
  () => {
    if (!mock && slowHold() && ready && Date.now() - bathAt < 8000) return;
    void poll();
  },
  mock ? 1000 : 5000,
);
