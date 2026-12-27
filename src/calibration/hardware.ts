import {
  benchTarget,
  benchLower,
  rampTarget,
  type Temperature,
} from "../temperature";
import type { panes } from "../ui/panes";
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
const descriptions = (d: Temperature) => [
  "Use plain water only. Close the Anova app and connect both devices. Select the unit shown on the Nano using the app’s °F/°C switch, then compare the water readings.",
  `Confirm the probe’s immersion limits. Place the sensing end in stirred ice water. Use normal mode. The app checks five readings within ${d.difference(1)} of ${d.format(0)}.`,
  `Put the probe in the same stirred, warm water as the Nano. Let both readings settle. Use water above ${d.format(20)}.`,
  "Seal the probe in a bag at cooking depth within its immersion limits. Keep it there for one minute. A 30-second signal gap interrupts the test.",
  `Remove the probe and leave it connected nearby. With plain water between the fill marks, start from idle. The test sets ${d.format(benchTarget)} → ${d.format(benchLower)} → ${d.format(benchTarget)}, checks the motor and readbacks, then stops the Nano on purpose. Start the timer test separately.`,
  `Stay at the Nano with plain water near ${d.format(benchTarget)}. The test sets ${d.format(benchTarget)}, sets a one-minute timer and watches for expiry or the motor stopping. Zero minutes can still mean seconds remain. The app requests Stop when the test ends.`,
  `Remove lid and sleeve. Start with plain water near ${d.format(benchTarget)}. After settling, the test lowers the setpoint toward ${d.format(rampTarget(20))} in 20 steps, one every 30 seconds, records bath response and requests Stop. Keep this page visible.`,
  "Keep the phone awake, this page visible and both devices nearby. The Nano can stay idle. A disconnect, hidden page or stale signal restarts the uninterrupted interval. ASYNC silence is recorded too.",
  `Prepare ${d.format(benchTarget)}, then tap Start cooker with plain water. Hot water can scald. Return here to save the reading. Close the tab, stay beside the Nano and stop it at its own controls. Reopen the app and report what happened.`,
];
type Snapshot = {
  ready: boolean;
  connected: boolean;
  water?: number;
  core?: number;
  display: Temperature;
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
  traces?: Partial<Record<BenchKind, string[]>>;
};
export type BenchKind = "changes" | "timer" | "ramp";
function validBook(book: RecordBook) {
  const lines = (values: unknown) =>
    Array.isArray(values) && values.every((v) => typeof v === "string");
  return (
    typeof book?.pair === "string" &&
    Array.isArray(book.results) &&
    book.results.length <= titles.length &&
    (!book.results.length || !!book.pair) &&
    book.results.every(
      (e) =>
        typeof e?.at === "string" &&
        typeof e.detail === "string" &&
        e.detail.trim(),
    ) &&
    lines(book.frames) &&
    (book.failures === undefined || lines(book.failures)) &&
    (book.link === undefined || typeof book.link === "string") &&
    (book.closure === undefined ||
      (book.results.length === 8 &&
        typeof book.closure === "string" &&
        !!book.closure)) &&
    (book.traces === undefined ||
      (!!book.traces &&
        typeof book.traces === "object" &&
        Object.values(book.traces).every(lines)))
  );
}
function samplesRange(d: Temperature, values: number[], absolute: boolean) {
  const format = absolute ? d.format : d.difference;
  return (
    format(Math.min(...values), 2) + " to " + format(Math.max(...values), 2)
  );
}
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
  const saved = get("guide", empty());
  let book = validBook(saved) ? saved : empty(),
    index = book.results.length,
    reopened = !!book.closure;
  let msg =
      book === saved
        ? ""
        : "The saved checks could not be read. Repeat the checks with both devices connected.",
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
  let recording: BenchKind | undefined;
  const period = mock ? 30 : 3600;
  const sensorSec = mock ? 6 : 60;
  const text = (id: string, value: string) => (field(id).textContent = value);
  const persist = () => save("guide", book);
  const complete = () =>
    !!book.pair &&
    book.results.length === titles.length &&
    book.pair === snapshot().pair;

  function frame(channel: string, line: string) {
    if (!book.pair || index >= titles.length || book.pair !== snapshot().pair)
      return;
    if (channel === "ASYNC") asyncPackets++;
    if (
      recording &&
      /^(Hardware |Probe |Nano flags |Nano (Sensors|Units|Target|reconnect) |Nano .* failed|App |Cooker disconnected|Nano fault|ASYNC$)/.test(
        channel,
      )
    ) {
      const traces = (book.traces ??= {});
      const rows = (traces[recording] ??= []);
      rows.push(line);
      if (rows.length > 96) rows.shift();
      persist();
    }
    if (!["ASYNC", "RX", "TX", "PROBE"].includes(channel)) return;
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
        (book.results[i]?.detail.startsWith("Manually confirmed")
          ? "Manual · "
          : book.results[i]
            ? "✓ "
            : String(i + 1) + ". ") + title;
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
      (index === 8 && reopened
        ? "Stop the Nano at its own controls, then select what happened while the app was closed. No reconnection needed."
        : (descriptions(snapshot().display)[index] ??
          "Continue to pot cooldown below. Download your report to keep the test details.")) +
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
    const pairOK = book.pair && s.pair === book.pair;
    if (
      !pairOK ||
      document.hidden ||
      !s.ready ||
      !s.connected ||
      (s.core === undefined && now - s.last < 10000) ||
      now < s.at ||
      now < s.last ||
      now < lastTick ||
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
    if (!tracking) return;
    if (now - started > 180000) {
      interrupt("Timed out.");
      return;
    }
    if (s.last <= lastSample || s.core === undefined || s.water === undefined)
      return;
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
          samplesRange(s.display, samples, index === 1),
      );
    }
  }
  let lastUnit = "";
  function refresh() {
    const s = snapshot(),
      now = Date.now();
    if (lastUnit !== s.display.unit) {
      lastUnit = s.display.unit;
      history();
    }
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
      s.water === undefined || !s.ready ? "—" : s.display.format(s.water);
    const probe =
      s.core === undefined || !s.connected ? "—" : s.display.format(s.core);
    text(
      "liveTest",
      "Nano " +
        nano +
        " · Probe " +
        probe +
        (s.ready && s.actual !== undefined
          ? " · Set " + s.display.format(s.actual)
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
    const verify = !field("scaleCard").hidden;
    text("pairNano", verify ? "Check Nano display" : "Connect cooker");
    if (verify) field("pairNano").disabled = false;
    const wrong = book.pair && s.pair && book.pair !== s.pair;
    const fresh =
      !!s.pair &&
      s.ready &&
      s.connected &&
      Number.isFinite(s.water) &&
      Number.isFinite(s.core) &&
      now >= s.last &&
      now >= s.at &&
      now - s.last < 10000 &&
      now - s.at < 15000;
    let reason = "";
    if (document.hidden) reason = "Keep this page visible.";
    else if (wrong)
      reason =
        "Reconnect the same devices or open Steps and recorded results to restart testing.";
    else if (s.blocked) reason = "Wait for the current operation to finish.";
    else if (index === 8 && reopened) {
      if (!field("outcome").value || s.running || (s.motor ?? 0) !== 0)
        reason = "Stop at the cooker, then select what you observed.";
    } else if (verify)
      reason = "Match the bath reading to the Nano display to continue.";
    else if (!fresh) reason = "Waiting for fresh readings from both devices.";
    const prepare =
      !reason && index === 8 && !book.closure && !s.running && s.motor === 0;
    if (!reason && (index === 4 || index === 5 || index === 6))
      reason =
        s.running || s.motor !== 0 ? "Waiting for a verified idle motor." : "";
    else if (
      !reason &&
      index === 8 &&
      !reopened &&
      !prepare &&
      (!s.running || !s.motor || s.motor < 0)
    )
      reason =
        "Waiting for a running motor reading. Use Start cooker in Manual.";
    if (
      !reason &&
      index === 8 &&
      !prepare &&
      !reopened &&
      (s.actual === undefined || !(Math.abs(s.actual - benchTarget) <= 0.04))
    )
      reason = "Set the cooker to " + s.display.format(benchTarget) + " first.";
    if (!reason && index === 7) reason = "Keep both devices connected.";
    const labels = [
      "Display matches · Continue",
      "Check ice water",
      "Compare warm readings",
      "Start depth test",
      "Run setpoint test",
      "Run timer test",
      "Run 10-minute ramp",
      "Monitoring both devices",
      reopened
        ? "Record observation"
        : prepare
          ? "Prepare " + s.display.format(benchTarget) + " · Open controls"
          : "Save reading before closure",
    ];
    text("nextTest", labels[index] ?? "Complete");
    field("nextTest").disabled =
      !!reason || tracking || active || (!!book.closure && !reopened);
    field("alreadyDone").hidden =
      index >= titles.length || !!book.closure || tracking || active;
    field("alreadyDone").disabled =
      document.hidden ||
      !fresh ||
      !!wrong ||
      s.blocked ||
      s.running ||
      s.motor !== 0;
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
          : samples.length +
            " / 5 consecutive within ±" +
            s.display.difference(1);
    text(
      "testStatus",
      active
        ? msg
        : book.closure && !reopened
          ? "Reading saved. Close the page, observe the cooker and stop it manually before returning."
          : tracking
            ? progress + (samples.length || !msg ? "" : " · " + msg)
            : [msg, reason].filter(Boolean).join(" "),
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
  field("alreadyDone").onclick = () => {
    const step = index;
    refresh();
    const button = field("alreadyDone");
    if (step !== index || button.hidden || button.disabled) return;
    const pair = snapshot().pair;
    const prior = prompt(
      `Already completed “${titles[step]}” with this same Nano and probe? Enter the observed result to count this step as manually confirmed. Leave blank to cancel. No commands will be sent.`,
    )?.trim();
    const s = snapshot();
    if (
      !prior ||
      step !== index ||
      s.pair !== pair ||
      !s.ready ||
      !s.connected ||
      s.blocked ||
      s.running ||
      s.motor !== 0
    )
      return;
    book.pair = pair;
    pass("Manually confirmed · " + prior);
    refresh();
  };
  field("nextTest").onclick = async () => {
    const step = index;
    refresh();
    if (
      step !== index ||
      field("nextTest").hidden ||
      field("nextTest").disabled
    )
      return;
    const s = snapshot();
    msg = "";
    if (index === 0) {
      book.pair = s.pair;
      pass("Confirmed against Nano display · " + field("liveTest").textContent);
    } else if (index <= 3) {
      tracking = true;
      started = Date.now();
      lastSample = started;
      if (mock && index !== 3) simulate(index === 1);
    } else if (index === 4 || index === 5 || index === 6) {
      const kind = index === 4 ? "changes" : index === 5 ? "timer" : "ramp";
      if (
        !mock &&
        !confirm(
          `Start the Nano with plain water at ${s.display.format(benchTarget)}? Hot water can scald. ` +
            (index === 4
              ? `This test lowers the setpoint to ${s.display.format(benchLower)} and returns to ${s.display.format(benchTarget)}.`
              : index === 5
                ? "This sets a one-minute timer. Allow up to 10 minutes."
                : `Ramp down to ${s.display.format(rampTarget(20))} over ten minutes after warm-up. Remove lid and sleeve.`) +
            " Stay beside the cooker. Use its controls if the page disconnects.",
        )
      )
        return;
      refresh();
      if (step !== index || field("nextTest").disabled) {
        msg =
          "Readings changed or expired during confirmation. Wait for fresh readings and retry.";
        refresh();
        return;
      }
      active = true;
      recording = kind;
      msg = "Checking Nano…";
      try {
        const detail = await run(kind);
        if (book.pair !== snapshot().pair)
          throw Error("Device pair changed during test.");
        pass(detail);
      } catch (e) {
        msg = String(e) + " Check the physical cooker before retrying.";
        book.failures = [
          ...(book.failures ?? []).slice(-19),
          new Date().toISOString() + " " + kind + " " + String(e),
        ];
        persist();
      } finally {
        recording = undefined;
        active = false;
      }
      if (index === 5 && kind === "changes")
        msg =
          "Setpoint test passed. The app stopped the Nano. Tap Run timer test when ready.";
      if (index === 6 && kind === "timer")
        msg = "Timer test passed. " + book.results[5].detail;
    } else if (index === 8) {
      if (reopened) {
        const detail = book.closure + " · Observed " + field("outcome").value;
        delete book.closure;
        pass(detail);
      } else if (!s.running) {
        ui.tab("manual");
        const target = field("target");
        target.value = s.display.fromC(benchTarget).toFixed(1);
        target.dispatchEvent(new Event("input", { bubbles: true }));
        field("start").scrollIntoView({ block: "center" });
      } else {
        book.closure =
          new Date().toISOString() +
          " · " +
          field("liveTest").textContent +
          " · running";
        persist();
        if (get("guide", empty()).closure !== book.closure) {
          delete book.closure;
          msg =
            "Reading could not be saved. Stop the Nano at its controls. Free storage before retrying.";
        }
      }
    }
    refresh();
  };
  field("pairNano").onclick = () => {
    if (!field("scaleCard").hidden)
      field("scaleCard").scrollIntoView({ block: "center" });
    else field("nano").click();
  };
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
        "Clear all hardware evidence? Notes, pot rates and session logs will remain.",
      )
    )
      return;
    book = empty();
    qualified = msg = "";
    resetLink();
    index = 0;
    reopened = false;
    persist();
    history();
    refresh();
  };
  const report = () =>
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
      ...Object.entries(book.traces ?? {}).flatMap(([kind, rows]) => [
        "Recent " + kind + " events",
        ...rows,
      ]),
      field("notes").value,
      field("pots").textContent,
      "Sample Bluetooth packets",
      ...book.frames,
    ].join("\n");
  field("report").onclick = () => ui.download("hardware.txt", report());
  field("shareHardware").onclick = async () =>
    text("shareHardware", await ui.shareText("hardware.txt", report()));
  history();
  if (index === 8 && reopened) ui.tab("cal");
  return {
    refresh,
    frame,
    interrupt,
    complete,
    inProgress: () => active || tracking,
    status: (s: string) => {
      msg = s;
      text("testStatus", s);
    },
    keepAwake: () =>
      !!book.pair && !qualified && index < 8 && !field("cal").hidden,
  };
}
