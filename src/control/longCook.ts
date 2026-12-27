import type { ProbeHistory } from "./probeHistory";
import { celsius } from "../temperature";

export const tolerance = 1 / 1.8;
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
  bathReady: boolean;
  reached: boolean;
  completed: boolean;
  events: string[];
};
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
    c.verified <= Number.MAX_SAFE_INTEGER &&
    [c.bathReady, c.reached, c.completed].every(
      (v) => typeof v === "boolean",
    ) &&
    c.completed === c.verified >= c.hours * 3600000 &&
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
    this.after = now;
    this.status = "Monitoring interrupted";
  }
  // Credit only intervals bounded by fresh readings from BOTH devices.
  sample({ now, bathAt, coreAt, bath, core }: Sample) {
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
    this.status = c.completed ? "Complete · Holding" : "Counting";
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
        message: "Core and bath at temperature. Timer started.",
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
    c.verified += at - previous;
    if (!c.completed && c.verified >= goal) {
      c.completed = true;
      this.status = "Complete · Holding";
      return {
        alarm: true,
        message:
          c.hours +
          " hours at temperature complete. The Nano will keep holding until you stop it.",
      };
    }
  }
}
