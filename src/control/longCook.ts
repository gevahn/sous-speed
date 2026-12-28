import { ImmersionWatch } from "./immersion";
import { HoldProjection } from "./holdProjection";
import type { ProbeHistory } from "./probeHistory";
import { celsius } from "../temperature";

export const tolerance = 5 / 1.8;
export const criticalLow = celsius(140);
const modelTolerance = 1 / 1.8;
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
  probeOnly?: number;
  slow?: boolean;
  checkMinutes?: number;
  sleepAt?: number;
  sleepWindows?: [number, number][];
  coreReady?: boolean;
  bathReady: boolean;
  reached: boolean;
  completed: boolean;
  events: string[];
};
export function totalTime(c: Checkpoint) {
  return c.verified + (c.estimated ?? 0) + (c.probeOnly ?? 0);
}
export function validCheckpoint(c: Checkpoint) {
  return (
    c &&
    validHold(c.target, c.hours) &&
    (c.checkMinutes === undefined || [0, 1, 5].includes(c.checkMinutes)) &&
    (c.slow === undefined || typeof c.slow === "boolean") &&
    (c.probeOnly === undefined ||
      (Number.isFinite(c.probeOnly) && c.probeOnly >= 0)) &&
    (c.sleepAt === undefined ||
      (Number.isFinite(c.sleepAt) && c.sleepAt >= c.started)) &&
    (c.sleepWindows === undefined ||
      (Array.isArray(c.sleepWindows) &&
        c.sleepWindows.every(
          (r, i, a) =>
            Array.isArray(r) &&
            r.length === 2 &&
            Number.isFinite(r[0]) &&
            Number.isFinite(r[1]) &&
            r[0] >= c.started &&
            r[1] > r[0] &&
            (!i || r[0] >= a[i - 1][1]),
        ))) &&
    (c.coreReady === undefined || typeof c.coreReady === "boolean") &&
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
  sensors?: readonly number[];
};
export class HoldClock {
  readonly immersion = new ImmersionWatch();
  readonly model = new HoldProjection();
  estimate?: number;
  waitingSince?: number;
  scheduled = false;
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
  private liveInRange = false;
  private outsideSince?: number;
  private incident = "";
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
    this.immersion.interrupt();
    this.previous = undefined;
    this.modeledPoint = undefined;
    this.after = now;
    this.status = "Monitoring interrupted";
  }
  // Change sources only at interval boundaries. An estimate never becomes
  // a verified reading, including when the probe catches up after a gap.
  monitor(input: Sample, missing: boolean, scheduled = false) {
    if (this.scheduled !== scheduled) {
      this.offlineAt = input.now;
      this.gapAlerted = false;
    }
    this.scheduled = scheduled;
    const { now, bathAt, bath } = input;
    const events: { message: string; alarm: boolean }[] = [];
    if (
      (missing || scheduled) &&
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
          if (!scheduled)
            events.push({
              alarm: false,
              message: "Probe signal lost. Estimating core from the live bath.",
            });
        }
        this.estimate = core;
        if (!scheduled && !this.gapAlerted && now - this.offlineAt >= 60000) {
          this.gapAlerted = true;
          events.push({
            alarm: true,
            message:
              "Probe offline for one minute. The estimate assumes the bag stays submerged. Check the bag and probe. Bath monitoring continues.",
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
          alarm: error > modelTolerance,
          message:
            "Live T" +
            (this.data.sensor + 1) +
            " restored. " +
            (error > modelTolerance
              ? "Reading differs from the model by more than 1°F. Check placement."
              : "Using live probe readings."),
        });
      }
      this.estimate = undefined;
      this.breakInterval(now);
    }
    const event = this.sample(missing ? { ...input, core: undefined } : input);
    if (event) events.push(event);
    if (
      this.liveInRange &&
      input.sensors &&
      bath !== undefined &&
      input.core !== undefined
    ) {
      const warning = this.immersion.observe(
        input.coreAt,
        bath,
        input.core,
        input.sensors,
      );
      if (warning) events.push(warning);
    } else this.immersion.interrupt();
    return events;
  }
  sample({ now, bathAt, coreAt, bath, core }: Sample, modeled = false) {
    const c = this.data;
    this.liveInRange = false;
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
    if (bath >= c.target - tolerance - 1e-9) c.bathReady = true;
    if (core >= c.target - tolerance - 1e-9) c.coreReady = true;
    if (!waterOK || !coreOK) {
      this.previous = undefined;
      const coreName = modeled ? "Estimated core" : "Core";
      const low =
        (c.bathReady || c.reached) && bath < criticalLow
          ? "Bath"
          : (c.coreReady || c.reached) && core < criticalLow
            ? coreName
            : "";
      const hot =
        !waterOK && bath > c.target
          ? "Bath"
          : !coreOK && core > c.target
            ? coreName
            : "";
      const cool =
        !waterOK && (c.bathReady || c.reached)
          ? "Bath"
          : !coreOK && (c.coreReady || c.reached)
            ? coreName
            : "";
      const issue = low
        ? low + " critically low"
        : hot
          ? hot + " above cooking range"
          : cool
            ? cool + " below cooking range"
            : "";
      this.status = issue
        ? issue + " · Time excluded"
        : !waterOK
          ? "Heating bath"
          : "Warming core";
      if (issue !== this.incident) {
        this.incident = issue;
        this.warned = false;
        this.outsideSince = issue ? now : undefined;
        if (issue && !low && !hot)
          return { alarm: false, message: issue + ". Time excluded." };
      }
      if (
        issue &&
        !this.warned &&
        (low || hot || now - this.outsideSince! >= 30000)
      ) {
        this.warned = true;
        return {
          alarm: true,
          message:
            issue +
            (low || hot ? "." : " for 30 seconds.") +
            (waterOK
              ? " Bath in range. Check for a floating bag or shifted probe."
              : " Check water level and Nano.") +
            " Monitoring continues.",
        };
      }
      if (
        !issue &&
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
      return;
    }
    this.incident = "";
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
    this.liveInRange = !modeled;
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
            : " hours at temperature complete. The Nano will keep holding until you stop it.") +
          (c.probeOnly
            ? " Includes " +
              duration(c.probeOnly) +
              " probe-only time without bath readings."
            : ""),
      };
    }
  }
}
