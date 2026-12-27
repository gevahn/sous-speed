import type { panes } from "../ui/panes";
import type { Temperature } from "../temperature";
import { shareText } from "../ui/share";
import { ProbeStats } from "./probeStats";
import { ProbeSignal } from "./probeSignal";

type Report = { summary: string; full: string };
export function diagnostics(
  ui: ReturnType<typeof panes>,
  version: string,
  mock: boolean,
  scale: () => Temperature,
  signalChange: (low: boolean, rssi?: number) => void,
) {
  const strength = new ProbeSignal(signalChange);
  const { field } = ui;
  const text = (id: string, value: string) => {
    if (field(id).textContent !== value) field(id).textContent = value;
  };
  let result = ui.get<Report | null>("lastBluetooth", null);
  if (
    !result ||
    typeof result.summary !== "string" ||
    typeof result.full !== "string"
  )
    result = null;
  let device: BluetoothDevice | undefined;
  let abort: AbortController | undefined;
  let active: ProbeStats | undefined;
  let armed = false,
    up = false,
    notifications = false;
  let timer = 0,
    lastSave = 0;
  let startTime = "";
  const elapsed = () => (active ? performance.now() - active.start : 0);
  function snapshot(status: string) {
    const stats = active!;
    const ms = elapsed(),
      info = stats.stats(ms);
    const summary = [
      "Sous Speed " +
        version +
        " · " +
        (mock ? "SIMULATION · " : "") +
        "Probe comparison · " +
        status +
        " · " +
        (ms / 1000).toFixed(1) +
        " s",
      "ADV " +
        stats.watching +
        " · " +
        info.adv.join(" · ") +
        (stats.adv.tip !== undefined
          ? " · T1 " + scale().format(stats.adv.tip)
          : ""),
      "GATT " +
        info.direct.join(" · ") +
        (stats.direct.tip !== undefined
          ? " · T1 " + scale().format(stats.direct.tip)
          : ""),
      info.link,
      ...(stats.steps.length
        ? ["Setup · " + stats.steps.slice(-10).join(" → ")]
        : []),
    ].join("\n");
    return {
      summary,
      full:
        summary +
        "\n" +
        startTime +
        "\nElapsed ms | ADV dBm mode temperatures °C | READ latency_ms sequence mode temperatures °C\n" +
        stats.trace.join("\n"),
    };
  }
  function display() {
    field("btResults").hidden = !result || !!active || armed;
    if (result && !active && !armed) text("btText", result.full);
  }
  function paint() {
    if (!active) return;
    const ms = elapsed(),
      stats = active.stats(ms);
    field("btBar").value = String(ms / 1000);
    text("btTime", Math.max(0, Math.ceil((60000 - ms) / 1000)) + " s");
    for (const [id, stream, details] of [
      ["adv", active.adv, stats.adv],
      ["read", active.direct, stats.direct],
    ] as const) {
      text(
        id + "Temp",
        stream.tip === undefined ? "—" : scale().format(stream.tip),
      );
      text(
        id + "Mode",
        stream.last === undefined
          ? "T1 · tip"
          : "T1 · " + ((ms - stream.last) / 1000).toFixed(1) + " s ago",
      );
      text(id + "Stats", details.join("\n"));
    }
    text("btHint", active.hint() + " " + active.advice(ms));
    text("btMessage", stats.link);
    if (ms - lastSave >= 10000) {
      lastSave = ms;
      ui.save("lastBluetooth", snapshot("Partial"));
    }
  }
  function finish(reason: string) {
    if (!active && !armed) return;
    armed = false;
    clearInterval(timer);
    if (active) {
      paint();
      result = snapshot(reason);
      const saved = ui.save("lastBluetooth", result);
      text(
        "btMessage",
        active.stats(elapsed()).link +
          "\n" +
          (saved
            ? "Latest report saved on this phone. Copy the summary to paste into chat."
            : "Local save unavailable. Copy or share now."),
      );
    }
    active = undefined;
    watch();
    text("btPhase", reason);
    field("btStart").hidden = false;
    field("btEnd").hidden = true;
    display();
  }
  function begin() {
    const stats = (active = new ProbeStats(performance.now(), up));
    stats.fallback = notifications;
    armed = false;
    lastSave = 0;
    startTime = new Date().toISOString();
    text("btPhase", mock ? "Simulation" : "Comparing");
    watch();
    paint();
    timer = window.setInterval(() => {
      if (elapsed() >= 60000) finish("Complete");
      else paint();
    }, 500);
  }
  // One advertisement watch per selected probe. Diagnostics temporarily
  // shares it, including during reconnection attempts.
  let watching = "";
  function stopWatch() {
    abort?.abort();
    abort = undefined;
    strength.clear();
  }
  function watch() {
    if (document.hidden || (!active && !up)) return stopWatch();
    if (abort) {
      if (active) active.watching = watching;
      return;
    }
    const report = (message: string) => {
      watching = message;
      if (active) active.watching = message;
    };
    abort = new AbortController();
    const { signal } = abort;
    const d = device;
    if (mock) report("Synthetic packets · no radio");
    else if (!d?.watchAdvertisements)
      report(
        "Scan unavailable. Enable Experimental Web Platform features in Chrome and relaunch. Direct reads still work.",
      );
    else {
      report("Starting scan");
      d.addEventListener(
        "advertisementreceived",
        (e) => {
          if (signal.aborted || e.device.id !== d.id) return;
          if (up) strength.receive(performance.now(), e.rssi);
          active?.broadcast(elapsed(), e.manufacturerData?.get(0x09c7), e.rssi);
        },
        { signal },
      );
      void (async () => {
        try {
          await d.watchAdvertisements({ signal });
          if (!signal.aborted) report("Scanning");
        } catch (e) {
          if (!signal.aborted)
            report(
              "Scan failed · " +
                (e instanceof DOMException ? e.name : "unavailable") +
                ". Check Bluetooth permissions. Direct reads continue.",
            );
        }
      })();
    }
  }
  function select(d: BluetoothDevice) {
    if (active && device && d.id !== device.id) finish("Probe changed");
    if (device !== d) stopWatch();
    device = d;
    if (armed) begin();
    else if (active) watch();
  }
  function link(ready: boolean) {
    up = ready;
    if (ready && armed) begin();
    active?.link(elapsed(), ready);
    if (!ready) {
      notifications = false;
      strength.clear();
    }
    watch();
  }
  function attempt(method: string) {
    notifications = method === "notify";
    if (!active) return;
    active.log(elapsed(), method);
    if (notifications) active.fallback = true;
  }
  function read(start: number, result: Uint8Array | string) {
    if (active && start >= active.start)
      active.read(elapsed(), performance.now() - start, result);
  }
  function demo(b: Uint8Array) {
    if (!active || !mock) return;
    const at = elapsed(),
      view = new DataView(new ArrayBuffer(23));
    view.setUint8(0, 1);
    new Uint8Array(view.buffer).set(b.slice(8, 23), 5);
    active.broadcast(at, view, -52);
    if (Math.floor(at / 2000) > active.direct.count) {
      const copy = b.slice();
      new DataView(copy.buffer).setUint32(4, Math.floor(at / 5000), true);
      active.read(at, 32, copy);
    }
  }
  field("btStart").onclick = () => {
    if (active || armed) return;
    if (!mock && !navigator.bluetooth) {
      text(
        "btHint",
        "Open this page in Android Chrome with Bluetooth enabled.",
      );
      return;
    }
    if (!up && field("probe").disabled && !device) {
      text("btHint", "Finish selecting the probe first.");
      return;
    }
    armed = true;
    field("btStart").hidden = true;
    field("btEnd").hidden = false;
    display();
    if (up || field("probe").disabled) begin();
    else {
      text("btPhase", "Select probe");
      text("btHint", "Choose the thermometer, not a Booster or Display.");
      field("notifyProbe").checked = false;
      field("probe").click();
    }
  };
  field("btEnd").onclick = () => finish("Stopped");
  field("btSave").onclick = () =>
    result && ui.download("sous-speed-bt.txt", result.full);
  field("btCopy").onclick = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.summary);
      text("btMessage", "Copied. Paste the summary into your chat.");
    } catch {
      text(
        "btMessage",
        "Clipboard unavailable. Open Report preview or tap Save.",
      );
    }
  };
  field("btShare").onclick = async () => {
    if (result)
      text(
        "btMessage",
        await shareText("sous-speed-bt.txt", result.full, result.summary),
      );
  };
  if (result) {
    text("btPhase", "Previous report");
    text("btMessage", result.summary);
  }
  display();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && active) finish("Page hidden");
    watch();
  });
  window.addEventListener("pagehide", () => {
    finish("Page closed");
    stopWatch();
  });
  return {
    expireSignal: () => strength.expire(performance.now()),
    select,
    stage: (name: string) => active?.stage(elapsed(), name),
    read,
    link,
    attempt,
    demo,
    finish,
    get running() {
      return !!active;
    },
    get armed() {
      return armed;
    },
  };
}
