import { fahrenheit } from "./protocol/nano";
import type { panes } from "./panes";
const titles = [
  "Check the Nano display",
  "Check the probe in ice water",
  "Compare both sensors",
  "Measure signal at depth",
  "Change the running setpoint",
  "Observe timer expiry",
  "Follow a falling setpoint",
  "Verify both connections",
  "Observe page closure",
];
const descriptions = [
  "Use plain water only. Close the Anova app and connect both devices. Compare the water temperature and unit below with the physical Nano.",
  "Confirm the probe’s immersion limits. Place the sensing end in stirred ice water. Use normal mode. The app checks five consecutive readings within 1°C of zero.",
  "Put the probe in the same stirred, warm water as the Nano. Let both readings settle. Use water above 20°C (68°F).",
  "Seal the probe in a bag at cooking depth within its immersion limits. Keep it there for one minute. A 30-second signal gap interrupts the test.",
  "Remove the probe from the pot. Leave it connected nearby. With plain water between the fill marks, start from idle. The test runs 35 → 36 → 35°C (95 → 96.8 → 95°F), checks motor and readbacks, then stops.",
  "Stay at the Nano with plain water. The test starts at 35°C (95°F), sets a one-minute timer and reads its countdown and motor. It requests Stop after observing expiry or timing out.",
  "Remove lid and sleeve. Start with warm plain water near 35°C (95°F). After settling, the test lowers the setpoint by 0.2°F every 30 seconds for ten minutes, records bath response and stops. Keep this page visible.",
  "Keep the phone awake, this page visible and both devices nearby. The Nano can stay idle. A disconnect, hidden page or stale signal restarts the uninterrupted interval. ASYNC silence is recorded too.",
  "Use the cooker controls below to start a supervised plain-water run at 35°C (95°F). Return here and save the current reading. Close the tab, observe the Nano, and stop it at its own controls. Reopen the app and report what happened.",
];
type Snapshot = {
  ready: boolean;
  connected: boolean;
  water?: number;
  core?: number;
  unit?: number | null;
  motor?: number;
  actual?: number;
  at: number;
  last: number;
  blocked: boolean;
  running: boolean;
  pair: string;
};
type Entry = { at: string; detail: string };
type RecordBook = {
  pair: string;
  results: Entry[];
  frames: string[];
  closure?: string;
  link?: string;
  failures?: string[];
};
export type BenchKind = "changes" | "timer" | "ramp";
const clock = (s: number) =>
  Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
export function hardware(
  ui: ReturnType<typeof panes>,
  mock: boolean,
  snapshot: () => Snapshot,
  run: (kind: BenchKind) => Promise<string>,
  cancel: () => void,
  simulate: (ice?: boolean) => void,
) {
  const { field, get, save } = ui;
  const empty = (): RecordBook => ({ pair: "", results: [], frames: [] });
  let book = get("guide", empty()),
    index = book.results.length,
    reopened = !!book.closure;
  let msg = "",
    tracking = false,
    started = 0,
    lastSample = 0,
    samples: number[] = [],
    gap = 0;
  let together = 0,
    seen = 0,
    maxGap = 0,
    previous = 0,
    asyncPackets = 0,
    baseline = 0,
    lastTick = 0,
    qualified = book.link ?? "";
  let active = false;
  const period = mock ? 30 : 3600;
  const sensorSec = mock ? 6 : 60;
  const text = (id: string, value: string) => (field(id).textContent = value);
  const persist = () => save("guide", book);
  const complete = () =>
    book.results.length === titles.length && book.pair === snapshot().pair;

  function frame(channel: string, line: string) {
    if (channel === "ASYNC") asyncPackets++;
    if (
      !book.pair ||
      index >= titles.length ||
      !["ASYNC", "RX", "TX", "PROBE"].includes(channel)
    )
      return;
    if (
      book.frames.filter((l) => l.includes(" " + channel + " ")).length <
      (channel === "ASYNC" ? 4 : 2)
    ) {
      book.frames.push(line);
      persist();
    }
  }
  function history() {
    field("historySteps").replaceChildren();
    titles.forEach((title, i) => {
      const row = document.createElement("div"),
        label = document.createElement("strong"),
        desc = document.createElement("p");
      label.textContent =
        (book.results[i] ? "✓ " : String(i + 1) + ". ") + title;
      desc.textContent =
        book.results[i]?.detail ?? (i === index ? "Current step" : "Pending");
      row.append(label, desc);
      field("historySteps").append(row);
    });
    text("count", index + " / " + titles.length);
    (field("progress") as unknown as HTMLProgressElement).value = index;
    text("stageTitle", titles[index] ?? "Hardware checks complete");
    text(
      "stageText",
      (descriptions[index] ??
        "Continue to pot cooldown below. Download your report to keep the test details.") +
        (mock && index < 8
          ? " Demo uses simulated readings, a 6 s depth check and a 30 s connection test."
          : ""),
    );
    field("closure").hidden = !(index === 8 && reopened);
    field("nextTest").hidden = index === titles.length;
    field("restartGuide").hidden = !index && !book.closure;
  }
  function clearSample() {
    if (tracking && mock) simulate();
    tracking = false;
    started = lastSample = gap = 0;
    samples = [];
  }
  function pass(detail: string) {
    clearSample();
    book.results.push({ at: new Date().toISOString(), detail });
    index = book.results.length;
    msg = "";
    persist();
    history();
  }
  function resetLink() {
    together = previous = seen = maxGap = 0;
    baseline = asyncPackets;
  }
  function interrupt(reason: string) {
    if (tracking) {
      clearSample();
      msg = reason + " Start this sample again.";
    }
    resetLink();
  }
  function monitor(s: Snapshot, now: number) {
    const pairOK = !book.pair || s.pair === book.pair;
    if (
      !pairOK ||
      document.hidden ||
      !s.ready ||
      !s.connected ||
      (s.core === undefined && now - s.last < 10000) ||
      now - s.at > 15000 ||
      now - s.last >= 30000 ||
      now - lastTick > 15000 ||
      (previous && s.last - previous >= 30000)
    ) {
      interrupt("Data interrupted.");
    } else {
      if (!together) {
        together = now;
        baseline = asyncPackets;
      }
      if (s.last !== previous && s.core !== undefined) {
        if (previous) maxGap = Math.max(maxGap, (s.last - previous) / 1000);
        previous = s.last;
        seen++;
      }
      if (
        !qualified &&
        book.pair &&
        s.core !== undefined &&
        now - together >= period * 1000 &&
        seen >= 10
      ) {
        qualified =
          (mock ? "30 s simulated" : "60 min") +
          " uninterrupted · " +
          seen +
          " readings · max gap " +
          maxGap.toFixed(1) +
          " s · " +
          (asyncPackets - baseline) +
          " ASYNC packets";
        book.link = qualified;
        persist();
      }
    }
    lastTick = now;
  }
  function collect(s: Snapshot, now: number) {
    if (tracking && s.blocked) {
      clearSample();
      msg = "Sampling paused. Finish the other operation and retry.";
      return;
    }
    if (!tracking || s.core === undefined || s.water === undefined) return;
    if (now - started > 180000) {
      interrupt("Timed out.");
      return;
    }
    if (s.last <= lastSample) return;
    const delta = (s.last - lastSample) / 1000;
    gap = Math.max(gap, delta);
    lastSample = s.last;
    const v = index === 2 ? s.core - s.water : s.core;
    if (index !== 3 && (Math.abs(v) > 1 || (index === 2 && s.water < 20))) {
      samples = [];
      msg = "Waiting for readings in range.";
      return;
    }
    samples.push(v);
    if (index === 3) {
      if (s.last - started >= sensorSec * 1000 && samples.length >= 4)
        pass(
          samples.length +
            " normal readings in " +
            ((s.last - started) / 1000).toFixed(0) +
            " s at depth · longest gap " +
            gap.toFixed(1) +
            " s",
        );
    } else if (samples.length >= 5) {
      pass(
        (index === 1 ? "Ice water" : "Probe minus bath") +
          " · 5 consecutive readings · " +
          Math.min(...samples).toFixed(2) +
          " to " +
          Math.max(...samples).toFixed(2) +
          " °C",
      );
    }
  }
  function refresh() {
    const s = snapshot(),
      now = Date.now();
    monitor(s, now);
    collect(s, now);
    if (
      index === 7 &&
      qualified &&
      !s.blocked &&
      !active &&
      book.pair === s.pair
    ) {
      pass(qualified);
    }
    const duration = together ? (now - together) / 1000 : 0;
    const nano =
      s.water === undefined || !s.ready
        ? "—"
        : (s.unit ? fahrenheit(s.water) : s.water).toFixed(1) +
          (s.unit ? "°F" : "°C");
    const probe =
      s.core === undefined || !s.connected ? "—" : s.core.toFixed(1) + "°C";
    text(
      "liveTest",
      "Nano " +
        nano +
        " · Probe " +
        probe +
        (s.ready && s.actual !== undefined
          ? " · Set " + s.actual.toFixed(1) + "°C"
          : ""),
    );
    text(
      "metrics",
      (qualified
        ? "Link test complete"
        : clock(duration) + " / " + clock(period) + " connected") +
        " · " +
        (asyncPackets - baseline) +
        " ASYNC",
    );
    field("pairNano").hidden = s.ready || (index === 8 && reopened);
    field("pairProbe").hidden = s.connected || (index === 8 && reopened);
    for (const id of ["nano", "probe"])
      field(id === "nano" ? "pairNano" : "pairProbe").disabled =
        field(id).disabled || field(id).textContent === "Disconnect";
    const wrong = book.pair && s.pair && book.pair !== s.pair;
    const fresh =
      !!s.pair &&
      s.ready &&
      s.connected &&
      now - s.last < 10000 &&
      now - s.at < 15000 &&
      s.core !== undefined;
    let reason = wrong
      ? "Reconnect the same devices or restart testing."
      : s.blocked
        ? "Wait for the current operation to finish."
        : !fresh
          ? "Waiting for fresh readings from both devices."
          : "";
    if (index === 8 && reopened)
      reason =
        field("outcome").value && !s.running
          ? ""
          : "Stop at the cooker, then select what you observed.";
    else if (!reason && (index === 4 || index === 5 || index === 6))
      reason =
        s.running || s.motor !== 0 ? "Waiting for a verified idle motor." : "";
    else if (!reason && index === 8 && (!s.running || !s.motor || s.motor < 0))
      reason =
        "Waiting for a running motor reading. Use Start cooker in the controls below.";
    if (index === 7) reason = "Keep both devices connected.";
    const labels = [
      "Display matches · Continue",
      "Check ice water",
      "Compare warm readings",
      "Start depth test",
      "Run setpoint test",
      "Run timer test",
      "Run 10-minute ramp",
      "Monitoring both devices",
      reopened ? "Record observation" : "Save reading before closure",
    ];
    text("nextTest", labels[index] ?? "Complete");
    field("nextTest").disabled =
      !!reason || tracking || active || (!!book.closure && !reopened);
    field("cancelTest").hidden = !tracking && !active;
    field("restartGuide").disabled =
      !!s.blocked || active || tracking || s.running;
    let progress = "";
    if (tracking)
      progress =
        index === 3
          ? clock((now - started) / 1000) +
            " / " +
            clock(sensorSec) +
            " · " +
            samples.length +
            " readings · max gap " +
            gap.toFixed(1) +
            " s"
          : samples.length + " / 5 consecutive within ±1°C";
    text(
      "testStatus",
      active
        ? msg
        : book.closure && !reopened
          ? "Reading saved. Close the page, observe the cooker and stop it manually before returning."
          : tracking
            ? progress + (samples.length ? "" : " · " + msg)
            : msg || reason,
    );
    if (index === titles.length)
      text(
        "testStatus",
        wrong
          ? "Different device pair. Restart checks to test this setup."
          : !s.ready || !s.connected
            ? "Reconnect the same cooker and probe to continue."
            : "",
      );
  }
  field("nextTest").onclick = async () => {
    refresh();
    if (field("nextTest").disabled) return;
    const s = snapshot();
    msg = "";
    if (index === 0) {
      book.pair = s.pair;
      pass("Confirmed against Nano display · " + field("liveTest").textContent);
    } else if (index <= 3) {
      tracking = true;
      started = Date.now();
      lastSample = s.last;
      if (mock && index !== 3) simulate(index === 1);
    } else if (index === 4 || index === 5 || index === 6) {
      const kind = index === 4 ? "changes" : index === 5 ? "timer" : "ramp";
      if (
        !mock &&
        !confirm(
          "Start the Nano with plain water at 35°C? " +
            (index === 4
              ? "This test raises it to 36°C and returns to 35°C."
              : index === 5
                ? "This sets a one-minute timer. Allow up to 10 minutes."
                : "Allow ten minutes plus warm-up. Remove lid and sleeve.") +
            " Stay beside the cooker. Use its controls if the page disconnects.",
        )
      )
        return;
      active = true;
      msg = "Checking Nano…";
      try {
        const detail = await run(kind);
        pass(detail);
      } catch (e) {
        msg = String(e) + " Check the physical cooker before retrying.";
        book.failures = [
          ...(book.failures ?? []).slice(-19),
          new Date().toISOString() + " " + kind + " " + String(e),
        ];
        persist();
      } finally {
        active = false;
      }
    } else if (index === 8) {
      if (reopened) {
        pass(book.closure + " · Observed " + field("outcome").value);
        delete book.closure;
        persist();
      } else {
        book.closure =
          new Date().toISOString() +
          " · " +
          field("liveTest").textContent +
          " · running";
        persist();
      }
    }
    refresh();
  };
  field("pairNano").onclick = () => field("nano").click();
  field("pairProbe").onclick = () => field("probe").click();
  field("outcome").onchange = refresh;
  field("cancelTest").onclick = () => {
    if (active) cancel();
    else {
      clearSample();
      msg = "Sample cancelled.";
      refresh();
    }
  };
  field("restartGuide").onclick = () => {
    if (
      !confirm(
        "Clear all hardware evidence and shadow approval? Notes, pot rates and session logs will remain.",
      )
    )
      return;
    book = empty();
    qualified = msg = "";
    resetLink();
    index = 0;
    reopened = false;
    persist();
    field("review").checked = false;
    save("review", false);
    save("shadow", "");
    history();
    refresh();
  };
  field("report").onclick = () =>
    ui.download(
      "hardware.txt",
      [
        mock ? "SIMULATION" : "HARDWARE",
        new Date().toISOString(),
        ...titles.map(
          (t, i) =>
            t +
            " — " +
            (book.results[i]
              ? book.results[i].at + " " + book.results[i].detail
              : "Pending"),
        ),
        ...(book.failures ?? []),
        field("notes").value,
        field("pots").textContent,
        "Sample Bluetooth packets",
        ...book.frames,
      ].join("\n"),
    );
  history();
  if (index === 8 && reopened) ui.tab("cal");
  return {
    refresh,
    frame,
    interrupt,
    complete,
    status: (s: string) => {
      msg = s;
      text("testStatus", s);
    },
    keepAwake: () =>
      !!book.pair && !qualified && index < 8 && !field("cal").hidden,
  };
}
