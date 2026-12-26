import { valid } from "./Controller";

// Surface and ambient are zero-based indices, not counts of embedded sensors.
export function coldest(t: number[], limit = 6) {
  let best = -1;
  for (let i = 0; i < Math.min(6, limit, t.length); i++) {
    if (t[i] >= -20 && t[i] <= 100 && (best < 0 || t[i] < t[best])) best = i;
  }
  return best;
}

// A missing or excluded locked channel is an invalid sample. Never substitute a different channel.
export function coreIndex(t: number[], limit = 6, locked?: number) {
  if (locked === undefined) return coldest(t, limit);
  return Number.isInteger(locked) &&
    locked >= 0 &&
    locked < Math.min(6, limit) &&
    t[locked] >= -20 &&
    t[locked] <= 100
    ? locked
    : -1;
}

export class CoreTracker {
  value?: number;
  at = 0;
  reason = "";
  usable = false;
  reacquired = false;
  private pending:
    | { at: number; last: number; min: number; max: number; count: number }
    | undefined;
  read(v: number, mode: number, prediction: number, now: number) {
    this.usable = false;
    this.reacquired = false;
    const ok = valid(v, this.value, mode, prediction);
    if (!ok && !valid(v, undefined, mode, prediction)) {
      this.pending = undefined;
      this.reason = mode
        ? "Probe mode invalid"
        : !prediction
          ? "Probe reports not inserted"
          : "No usable in-meat sensor";
      return false;
    }
    if (!ok) {
      const p = this.pending;
      if (
        !p ||
        now - p.last > 10000 ||
        now - p.at > 20000 ||
        !valid(v, p.min, mode, prediction) ||
        !valid(v, p.max, mode, prediction)
      ) {
        this.pending = { at: now, last: now, min: v, max: v, count: 1 };
      } else if (now - p.last >= 1000) {
        p.min = Math.min(p.min, v);
        p.max = Math.max(p.max, v);
        p.last = now;
        p.count++;
      }
      if (
        !this.pending ||
        this.pending.count < 3 ||
        now - this.pending.at < 4000
      ) {
        this.reason = "Core jump • confirming readings";
        return false;
      }
    }
    this.usable = true;
    this.reacquired = !ok;
    this.reason = ok ? "" : "Core reacquired";
    this.at = now;
    this.value = v;
    this.pending = undefined;
    return true;
  }
}
