import { HoldProjection } from "./holdProjection";
import type { ProbeHistory } from "./probeHistory";
import { celsius } from "../temperature";

export const tolerance = 1 / 1.8;
// A dial adjustment changes the heater only. Compare each new setting
// with the original cook goal so successive nudges cannot move the band.
export function holdSetpointOK(target: number, setting: number | undefined) {
  return (
    setting !== undefined &&
    Number.isFinite(setting) &&
    setting <= celsius(180) + 1e-9 &&
    Math.abs(setting - target) <= tolerance + 1e-9
  );
}
export function validHold(target: number, hours: number) {
  return (
    Number.isFinite(target) &&
    target >= celsius(145) &&
    target <= celsius(180) &&
    Number.isInteger(hours * 4) &&
    hours >= 0.25 &&
    hours <= 72
  );
}
export function duration(ms: number) {
  const t = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
export type Checkpoint = {
  history?: ProbeHistory;
  target: number;
  hours: number;
  nano: string;
  probe: string;
  sensor: number;
  started: number;
  verified: number;
  estimated?: number;
  bathReady: boolean;
  reached: boolean;
  completed: boolean;
  events: string[];
};
export function totalTime(c: Checkpoint) {
  return c.verified + (c.estimated ?? 0);
}
export function validCheckpoint(c: Checkpoint) {
  return (
    c &&
    validHold(c.target, c.hours) &&
    typeof c.nano === "string" &&
    typeof c.probe === "string" &&
    Number.isInteger(c.sensor) &&
    c.sensor >= 0 &&
    c.sensor < 6 &&
    Number.isFinite(c.started) &&
    Number.isFinite(c.verified) &&
    c.verified >= 0 &&
    (c.estimated === undefined ||
      (Number.isFinite(c.estimated) && c.estimated >= 0)) &&
    totalTime(c) <= Number.MAX_SAFE_INTEGER &&
    [c.bathReady, c.reached, c.completed].every(
      (v) => typeof v === "boolean",
    ) &&
    c.completed === totalTime(c) >= c.hours * 3600000 &&
    Array.isArray(c.events) &&
    c.events.every((v) => typeof v === "string")
  );
}
type Sample = {
  now: number;
  bathAt: number;
  coreAt: number;
  bath?: number;
  core?: number;
};
export class HoldClock {
  readonly model = new HoldProjection();
  estimate?: number;
  private modeledPoint?: [number, number, number];
  private offlineAt = 0;
  private invalidAt?: number;
  invalidFor(now: number, invalid: boolean) {
    if (!invalid) this.invalidAt = undefined;
    else this.invalidAt ??= now;
    return (now - (this.invalidAt ?? now)) / 1000;
  }
  private gapAlerted = false;
  private previous?: number;
  private outsideSince?: number;
  private warned = false;
  private after: number;
  private warmWarning = false;
  status = "Waiting for fresh readings";
  constructor(
    readonly data: Checkpoint,
    now: number,
  ) {
    this.after = now;
  }
  breakInterval(now: number) {
    this.previous = undefined;
    this.modeledPoint = undefined;
    this.after = now;
    this.status = "Monitoring interrupted";
  }
  // Change sources only at interval boundaries. An estimate never becomes
  // a verified reading, including when the probe catches up after a gap.
  monitor(input: Sample, missing: boolean) {
    const { now, bathAt, bath } = input;
    const events: { message: string; alarm: boolean }[] = [];
    if (
      missing &&
      bath !== undefined &&
      Number.isFinite(bath) &&
      bathAt <= now &&
      now - bathAt <= 15000
    ) {
      const core = this.model.project(bathAt / 1000, bath);
      if (core !== undefined) {
        if (this.estimate === undefined) {
          this.breakInterval(now);
          this.offlineAt = now;
          this.gapAlerted = false;
          events.push({
            alarm: false,
            message: "Probe signal lost. Estimating core from the live bath.",
          });
        }
        this.estimate = core;
        if (!this.gapAlerted && now - this.offlineAt >= 60000) {
          this.gapAlerted = true;
          events.push({
            alarm: true,
            message:
              "Probe offline for one minute. Core is estimated. Check the bag and probe. Bath monitoring continues.",
          });
        }
        const before = this.data.estimated ?? 0;
        const e = this.sample({ ...input, core, coreAt: bathAt }, true);
        // Keep the actual prediction made at each Nano poll, including warmup
        // intervals that did not count. A later fit must not rewrite history.
        const h = this.data.history;
        if (h && !h.warning && bathAt >= this.after) {
          const p = this.modeledPoint;
          if (
            p &&
            bathAt > p[0] &&
            bathAt - p[0] <= 15000 &&
            p[0] >= (h.trace?.at(-1)?.[1] ?? 0)
          ) {
            (h.trace ??= []).push([
              p[0],
              bathAt,
              p[1],
              bath,
              p[2],
              core,
              (this.data.estimated ?? 0) > before,
            ]);
          }
          this.modeledPoint = [bathAt, bath, core];
        }
        if (e) events.push(e);
        return events;
      }
    }
    if (this.estimate !== undefined) {
      if (input.core !== undefined && now - input.coreAt < 10000) {
        const error = Math.abs(input.core - this.estimate);
        events.push({
          alarm: error > tolerance,
          message:
            "Live T" +
            (this.data.sensor + 1) +
            " restored. " +
            (error > tolerance
              ? "Reading differs from the model by more than 1°F. Check placement."
              : "Using live probe readings."),
        });
      }
      this.estimate = undefined;
      this.breakInterval(now);
    }
    const event = this.sample(missing ? { ...input, core: undefined } : input);
    if (event) events.push(event);
    return events;
  }
  sample({ now, bathAt, coreAt, bath, core }: Sample, modeled = false) {
    const c = this.data;
    const at = Math.min(coreAt, bathAt);
    if (
      at < this.after ||
      core === undefined ||
      bath === undefined ||
      !Number.isFinite(core) ||
      !Number.isFinite(bath) ||
      now - coreAt >= 10000 ||
      now - bathAt > 15000 ||
      Math.max(coreAt, bathAt) > now
    ) {
      this.previous = undefined;
      this.status = "Waiting for fresh readings";
      return;
    }
    const waterOK = Math.abs(bath - c.target) <= tolerance + 1e-9;
    const coreOK = Math.abs(core - c.target) <= tolerance + 1e-9;
    if (waterOK) c.bathReady = true;
    if (!waterOK || !coreOK) {
      this.previous = undefined;
      const issue =
        !waterOK && (c.bathReady || bath > c.target)
          ? "Bath outside target band"
          : !coreOK && (c.reached || core > c.target)
            ? "Core outside target band"
            : "";
      this.status = issue || (!waterOK ? "Heating bath" : "Warming core");
      if (issue) {
        if (this.outsideSince === undefined) {
          this.outsideSince = now;
          return { alarm: false, message: issue + ". Timer suspended." };
        }
        if (!this.warned && now - this.outsideSince >= 30000) {
          this.warned = true;
          return {
            alarm: true,
            message: issue + " for 30 seconds. Check the Nano and probe.",
          };
        }
      } else {
        this.outsideSince = undefined;
        if (
          !this.warmWarning &&
          ((!c.bathReady && now - c.started >= 3600000) ||
            (!c.reached && now - c.started >= 21600000))
        ) {
          this.warmWarning = true;
          return {
            alarm: true,
            message:
              "Still warming. Check water level, heater and probe placement.",
          };
        }
      }
      return;
    }
    this.status = c.completed
      ? "Complete · Holding"
      : modeled
        ? "Counting estimated time"
        : "Counting";
    const previous = this.previous;
    if (previous !== undefined && at < previous) {
      this.breakInterval(previous);
      return {
        alarm: true,
        message: "Clock moved backwards. Check the phone time.",
      };
    }
    this.previous = at;
    const recovered = this.outsideSince !== undefined;
    this.outsideSince = undefined;
    this.warned = false;
    if (!c.reached) {
      c.reached = true;
      return {
        alarm: false,
        message: modeled
          ? "Estimated core and bath in range. Estimated timing started."
          : "Core and bath at temperature. Timer started.",
      };
    }
    if (recovered)
      return {
        alarm: false,
        message: "Back in range. Out-of-range time excluded.",
      };
    if (previous === undefined || at <= previous) return;
    if (at - previous > 15000)
      return {
        alarm: true,
        message: "Monitoring gap. Unverified time excluded.",
      };
    const goal = c.hours * 3600000;
    if (modeled) c.estimated = (c.estimated ?? 0) + (at - previous);
    else c.verified += at - previous;
    if (!c.completed && totalTime(c) >= goal) {
      c.completed = true;
      this.status = "Complete · Holding";
      return {
        alarm: true,
        message:
          c.hours +
          (c.estimated
            ? " h estimated goal reached. Includes " +
              duration(c.estimated) +
              " modeled time. Check the food and probe. The Nano will keep holding until you stop it."
            : " hours at temperature complete. The Nano will keep holding until you stop it."),
      };
    }
  }
}
