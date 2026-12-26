import { choose, connectNano, connectProbe } from "./ble/link";
import { NanoClient } from "./ble/NanoClient";
import { Supervisor } from "./control/Supervisor";
import { probe } from "./protocol/probe";
import { Cmd, celsius, fahrenheit, value } from "./protocol/nano";
import { simulator } from "./sim/devices";
import { plot } from "./chart";

const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;
const show = (id: string, t: string) => (el(id).textContent = t);
const mock = new URLSearchParams(location.search).get("mock") === "1";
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
  if (!wake && !document.hidden && since)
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
    if (!p.mode) core = p.t[p.core];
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
  stopping = true;
  render();
  try {
    await c.stop();
    if (control === c) {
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
  if (!c || reading || busy || stopping) return;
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
    if (actual !== undefined && Math.abs(t - actual) > 0.06)
      show(
        "info",
        "Setpoint changed on the Nano. Review before applying a new target.",
      );
    actual = t;
    water = r.water;
    bathAt = Date.now();
    if (r.motor !== undefined) running(r.motor > 0);
    ready = true;
    badge(false, "Online");
  } catch (e) {
    if (c === control) {
      ready = false;
      badge(false, "Check");
      show("info", String(e));
      if (since) warn(String(e));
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
            if (s.alerts & 496) void fault(control);
            if (s.alerts & 2048) {
              control.cancel();
              control.nano.invalidate();
              ready = false;
              render();
            }
            if (s.alerts & 2 && !(s.previous & 2)) running(true);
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
      if (!isProbe && (since || busy || stopping)) {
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
  if (document.hidden) control?.cancel();
  else void lock();
};
window.onbeforeunload = (e) => {
  if (!mock && (since || busy || stopping)) e.preventDefault();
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
setInterval(() => void poll(), mock ? 1000 : 5000);
