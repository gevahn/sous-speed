import {
  duration,
  criticalLow,
  totalTime,
  tolerance,
  validHold,
  type Checkpoint,
  type HoldClock,
} from "../control/longCook";
import { renderComparison } from "./holdComparison";
import { historyStats, pendingSamples } from "../control/probeHistory";
import { celsius, type Temperature } from "../temperature";

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
function text(id: string, v: string) {
  const e = field(id);
  if (e.textContent !== v) e.textContent = v;
}
export function longPanel() {
  let selected = false;
  let target = celsius(155);
  let currentScale: Temperature;
  function edit(scale: Temperature) {
    currentScale = scale;
    field("holdTarget").value = Number.isFinite(target)
      ? scale.fromC(target).toFixed(1)
      : "";
    text("holdUnit", scale.symbol);
  }
  field("holdTarget").oninput = () => {
    target = currentScale.toC(field("holdTarget").valueAsNumber);
  };
  function showLong(value: boolean) {
    selected = value;
    field("longMode").setAttribute("aria-pressed", String(value));
    field("speedMode").setAttribute("aria-pressed", String(!value));
    field("longPanel").hidden = !value;
    field("speedPanel").hidden = value;
  }
  function render(
    d: Temperature,
    clock: HoldClock | undefined,
    paused: Checkpoint | undefined,
    inputs: {
      busy: boolean;
      blocked: boolean;
      good: boolean;
      fresh: boolean;
      scheduledMs: number;
      lastAt: number;
      water?: number;
      core?: number;
      motor?: number;
      running: boolean;
      actual?: number;
      choice: number;
      matching: boolean;
      low: boolean;
      reason: string;
      awake: boolean;
    },
  ) {
    const i = inputs;
    const c = clock?.data ?? paused;
    const t = c?.target ?? target;
    const hours = c?.hours ?? field("holdHours").valueAsNumber;
    const pin = c?.sensor ?? i.choice;
    field("longMode").disabled = field("speedMode").disabled = i.blocked || !!c;
    if (!selected) return;
    if (currentScale !== d) edit(d);
    field("holdSetup").hidden = !!c;
    field("testAlert").hidden = !!c;
    field("holdProgress").hidden = !c;
    field("holdStart").hidden = !!clock;
    field("holdClear").hidden = !paused;
    field("holdClear").disabled = i.busy;
    field("holdHistory").hidden = !c;
    const slow = field("holdSlow").checked;
    field("holdInterval").hidden = !slow;
    const interval = slow && Number(field("holdMinutes").value);
    text(
      "holdPower",
      slow
        ? interval
          ? (clock && !i.scheduledMs
              ? "Using frequent readings while scheduled log checks are unavailable. "
              : "The probe log replaces estimates at each check-in. ") +
            "Probe alerts may wait until then or until Chrome wakes."
          : "Slower Bluetooth reads. Screen can sleep. In-range probe logs count after wake even without bath history. Alerts may be delayed until you return."
        : "Screen stays awake during monitoring.",
    );
    const fmt = (v?: number) => (v === undefined ? "—" : d.format(v));
    const phase = clock?.scheduled
      ? c?.completed
        ? "Holding"
        : c?.reached
          ? "Monitoring"
          : "Warming"
      : clock?.estimate !== undefined
        ? "Estimating"
        : clock
          ? c?.completed
            ? "Holding"
            : c?.reached
              ? "Monitoring"
              : "Warming"
          : paused
            ? "Paused"
            : "Setup";
    text("holdPhase", phase);
    if (c) {
      text("holdWater", fmt(i.water));
      text(
        "holdCoreLabel",
        clock?.estimate !== undefined ? "Estimated core" : "Core",
      );
      text("holdCore", fmt(clock?.estimate ?? i.core));
      text("holdPin", "Locked T" + (pin + 1));
      const total = totalTime(c);
      text(
        "holdTimeLabel",
        c.probeOnly
          ? "Time at temperature · includes probe-only time"
          : c.estimated
            ? "Time at temperature · includes estimates"
            : "Verified time at temperature",
      );
      text(
        "holdSplit",
        c.estimated || c.probeOnly
          ? [
              duration(c.verified) + " measured",
              c.estimated ? duration(c.estimated) + " estimated" : "",
              c.probeOnly
                ? duration(c.probeOnly) + " probe only (bath unknown)"
                : "",
            ]
              .filter(Boolean)
              .join(" + ")
          : "",
      );
      text("heldTime", duration(total));
      field("heldBar").value = String(Math.min(1, total / (hours * 3600000)));
      text(
        "holdRemaining",
        c.completed
          ? c.estimated
            ? "Estimated goal reached · Hold until Stop"
            : "Goal reached · Hold until Stop"
          : duration(hours * 3600000 - total) + " remaining",
      );
      text(
        "holdTotal",
        (i.scheduledMs && i.lastAt
          ? "Last probe " +
            fmt(clock?.data.history?.observedCore) +
            " · " +
            Math.max(0, Math.floor((Date.now() - i.lastAt) / 1000)) +
            " s ago · "
          : "") +
          "Elapsed " +
          duration(Date.now() - c.started) +
          " · Goal " +
          hours +
          " h at " +
          fmt(t) +
          (i.actual === undefined ? "" : " · Nano set to " + fmt(i.actual)),
      );
      const h = c.history,
        count = h?.samples.length ?? 0;
      const parts: string[] = [];
      if (h) {
        if (count) {
          const { min, max, outside } = historyStats(c);
          parts.push(
            count +
              " recovered readings · T" +
              (pin + 1) +
              " " +
              fmt(min) +
              " – " +
              fmt(max) +
              " · " +
              outside +
              " outside the target band.",
          );
        }
        if (h.warning) parts.push(h.warning);
        else if (h.pending.length)
          parts.push(
            pendingSamples(h) +
              " readings pending." +
              (h.retry
                ? " Check probe history access and reconnect if needed."
                : ""),
          );
        if (h.missing) parts.push(h.missing + " no longer on the probe.");
        if (
          count &&
          !c.probeOnly &&
          !h.samples.some((s) => s.credited !== undefined)
        )
          parts.push("No matching bath intervals. Timer unchanged.");
      }
      text("holdRecovered", parts.join(" "));
      renderComparison("holdComparison", c, d);
      field("holdExport").hidden = !count;
      const events = field("holdEvents");
      if (
        events.firstElementChild?.textContent !== c.events.at(-1) ||
        events.childElementCount !== c.events.length
      ) {
        events.replaceChildren(
          ...c.events
            .slice()
            .reverse()
            .map((v) => {
              const li = document.createElement("li");
              li.textContent = v;
              return li;
            }),
        );
      }
    }
    const valid = validHold(t, hours);
    text(
      "holdRules",
      valid
        ? "Count while bath and core are both " +
            fmt(t - tolerance) +
            "–" +
            fmt(t + tolerance) +
            ". After warmup, alert immediately below " +
            fmt(criticalLow) +
            " or above range, and after 30 seconds below range. Probe gaps use estimated core with live bath readings. Alert at " +
            hours +
            " h and keep holding."
        : "Choose " +
            fmt(celsius(145)) +
            "–" +
            fmt(celsius(180)) +
            " and 0.25–72 h in quarter hours.",
    );
    const reason = !valid
      ? "Check the target and duration."
      : !i.matching
        ? "Reconnect the original Nano and probe."
        : !i.good
          ? "Connect the Nano and verify its bath reading."
          : !i.fresh || pin < 0
            ? "Insert the probe and select a valid in-meat sensor."
            : i.motor === undefined || i.running !== i.motor > 0
              ? "Waiting for motor status."
              : paused && !i.running
                ? "Nano is idle. Inspect the interruption before restarting at the cooker."
                : i.running && !Number.isFinite(i.actual)
                  ? "Waiting for Nano setpoint."
                  : "";
    field("holdStart").disabled = !!reason || i.busy;
    text(
      "holdStart",
      (paused
        ? "Resume monitoring"
        : i.running
          ? "Monitor running bath"
          : "Start long cook") + (pin >= 0 ? " · T" + (pin + 1) : ""),
    );
    text(
      "holdStatus",
      clock
        ? (clock.estimate !== undefined
            ? clock.scheduled
              ? "Between check-ins · "
              : "Probe offline · " +
                (clock.model.fitted ? "Fitted model" : "2-inch model") +
                " · "
            : "") +
            clock.status +
            (clock.immersion.alerted ? " · Check bag immersion" : "") +
            (i.low ? " · Probe battery low" : "") +
            (i.awake || slow ? "" : " · Keep screen awake manually")
        : (paused
            ? i.reason + " · Only recovered time counts during sleep. "
            : "") +
            (reason ||
              "Lock T" +
                (pin + 1) +
                " at " +
                fmt(i.core) +
                ". " +
                (i.running
                  ? "Nano stays at " + fmt(i.actual) + "."
                  : "Check that the Nano timer is cleared.")),
    );
    return !reason && !i.busy;
  }
  return {
    get selected() {
      return selected;
    },
    get target() {
      return target;
    },
    showLong,
    render,
  };
}
