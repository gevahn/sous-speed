import { probe, temperatures } from "../protocol/probe";

export function advertisement(view: DataView) {
  // Web Bluetooth removes the two-byte manufacturer key. Product 1 is a
  // thermometer. Reject relay packets, even when they contain probe data.
  if (view.byteLength < 20 || view.getUint8(0) !== 1) return;
  const mode = view.getUint8(18) & 3;
  const values = temperatures(
    new Uint8Array(view.buffer, view.byteOffset + 5, 13),
  );
  return { mode, t: mode === 1 ? values.slice(0, 1) : values };
}
const modes = ["Normal", "Instant", "Reserved", "Error"];
const seconds = (ms: number) => (ms / 1000).toFixed(1) + " s";
class Stream {
  count = 0;
  last?: number;
  gap = 0;
  changes = 0;
  mode = "";
  tip?: number;
  receive(ms: number, mode: number, t: number[]) {
    this.count++;
    this.gap = Math.max(this.gap, ms - (this.last ?? 0));
    this.last = ms;
    if (this.mode && this.mode !== modes[mode]) this.changes++;
    this.mode = modes[mode];
    this.tip = mode <= 1 ? t[0] : undefined;
  }
  stats(ms: number) {
    return [
      this.mode || "No sample",
      this.changes + " mode changes",
      "Max gap " + seconds(Math.max(this.gap, ms - (this.last ?? 0))),
    ];
  }
}
export class ProbeStats {
  adv = new Stream();
  direct = new Stream();
  trace: string[] = [];
  seen = 0;
  levels: number[] = [];
  latencies: number[] = [];
  failures = 0;
  timeouts = 0;
  timeoutsWithAds = 0;
  advances = 0;
  resets = 0;
  repeats = 0;
  sequence?: number;
  private fullSeq?: number;
  private fullAt = 0;
  private fullGap = 0;
  private fullCount = 0;
  disconnects = 0;
  downAt?: number;
  downtime = 0;
  fallback = false;
  watching = "Starting scan";
  steps: string[] = [];
  private current?: { name: string; at: number };
  stage(ms: number, name: string) {
    if (this.current) {
      const detail = this.current.name + " " + seconds(ms - this.current.at);
      this.steps.push(detail + (name === "Failed" ? " failed" : ""));
      this.log(ms, this.steps.at(-1)!);
    }
    this.current =
      name === "Failed" || name === "Ready" ? undefined : { name, at: ms };
  }
  advice(ms: number) {
    if (this.timeoutsWithAds)
      return "The radio was still broadcasting. Close other thermometer apps and retry the direct connection before moving the probe.";
    if (this.direct.count && this.direct.mode === "Instant")
      return "Instant Read only reports T1. Check insertion and wait for Normal mode before cooking.";
    if (
      this.direct.count &&
      this.direct.mode === "Normal" &&
      !this.advances &&
      this.repeats >= 3 &&
      ms >= 15000
    )
      return "Reads returned the same sequence. Check for a fresh measurement before relying on these temperatures.";
    if (this.advances && !this.adv.count)
      return "Direct measurements are advancing. Missing browser broadcasts alone do not indicate radio failure.";
    if (this.fallback && !this.direct.count)
      return "Notifications were attempted. Disconnect and start a new comparison to test direct reads.";
    if (this.failures || this.disconnects)
      return "Check the setup steps in the report. Close other thermometer apps and retry the selected probe.";
    if (this.advances)
      return "New measurements are arriving. No reconnection needed.";
    return "";
  }
  constructor(
    public readonly start: number,
    connected: boolean,
  ) {
    this.downAt = connected ? undefined : 0;
  }
  log(ms: number, msg: string) {
    if (this.trace.length < 2500) this.trace.push(Math.round(ms) + " " + msg);
  }
  link(ms: number, up: boolean) {
    if (up) {
      if (this.downAt !== undefined) this.downtime += ms - this.downAt;
      this.downAt = undefined;
    } else if (this.downAt === undefined) {
      this.downAt = ms;
      this.disconnects++;
    }
    this.log(ms, up ? "GATT ready" : "GATT disconnected");
  }
  broadcast(ms: number, data?: DataView, rssi?: number) {
    this.seen++;
    const packet = data && advertisement(data);
    if (typeof rssi === "number" && rssi < 127 && Number.isFinite(rssi))
      this.levels.push(rssi);
    if (!packet) {
      this.log(
        ms,
        "ADV " +
          (data
            ? "unexpected product/length"
            : "manufacturer data unavailable"),
      );
      return;
    }
    this.adv.receive(ms, packet.mode, packet.t);
    this.log(
      ms,
      "ADV " + (rssi ?? "-") + " " + this.adv.mode + " " + packet.t.join(","),
    );
  }
  read(ms: number, delay: number, result: Uint8Array | string) {
    const dt = Math.round(delay);
    if (typeof result === "string" || result.length < 30) {
      if (result === "timeout") {
        this.timeouts++;
        if (this.adv.last !== undefined && this.adv.last >= ms - delay)
          this.timeoutsWithAds++;
      }
      this.failures++;
      this.log(
        ms,
        "READ " +
          dt +
          " " +
          (typeof result === "string" ? result : "short packet"),
      );
      return;
    }
    const p = probe(result);
    this.latencies.push(dt);
    this.direct.receive(ms, p.mode, p.t);
    if (this.sequence !== undefined) {
      if (p.newest > this.sequence) this.advances++;
      else if (p.newest < this.sequence) this.resets++;
      else this.repeats++;
    }
    this.sequence = p.newest;
    if (!p.mode && p.newest !== this.fullSeq) {
      this.fullSeq = p.newest;
      this.fullGap = Math.max(this.fullGap, ms - this.fullAt);
      this.fullAt = ms;
      this.fullCount++;
    }
    this.log(
      ms,
      "READ " +
        dt +
        " " +
        p.newest +
        " " +
        this.direct.mode +
        " " +
        (p.mode === 1 ? p.t.slice(0, 1) : p.t).join(","),
    );
  }
  stats(ms: number) {
    const level = this.levels.length
      ? Math.round(
          this.levels.reduce((a, b) => a + b, 0) / this.levels.length,
        ) + " dBm avg"
      : "RSSI —";
    const sorted = this.latencies.slice().sort((a, b) => a - b);
    const latency = sorted.length
      ? sorted[Math.floor(sorted.length / 2)] +
        " ms median · " +
        sorted.at(-1) +
        " ms max"
      : "Latency —";
    const down =
      this.downtime + (this.downAt === undefined ? 0 : ms - this.downAt);
    return {
      adv: [
        this.adv.count + " decoded / " + this.seen + " seen",
        ((this.adv.count * 1000) / Math.max(1, ms)).toFixed(1) + " /s",
        level,
        ...this.adv.stats(ms),
      ],
      direct: [
        this.direct.count + " OK / " + this.failures + " failed",
        this.timeouts + " timeouts",
        latency,
        "Seq " + (this.sequence ?? "—") + " · " + this.advances + " advances",
        this.fullCount +
          " distinct full samples · longest gap " +
          seconds(Math.max(this.fullGap, ms - this.fullAt)),
        ...this.direct.stats(ms),
      ],
      link:
        (this.timeouts
          ? this.timeoutsWithAds +
            "/" +
            this.timeouts +
            " timeouts overlapped broadcasts · "
          : "") +
        this.disconnects +
        " disconnects · " +
        seconds(down) +
        " without GATT ready · " +
        this.repeats +
        " repeated sequences · " +
        this.resets +
        " resets" +
        (this.fallback ? " · Notification path active or attempted" : ""),
    };
  }
  hint() {
    if (this.watching !== "Scanning") return this.watching;
    if (!this.seen)
      return "Watching for broadcasts. No events from Chrome yet.";
    if (!this.adv.count)
      return "Events arrived without usable probe data. Disconnect, then select the thermometer again to grant manufacturer data access.";
    if (this.timeoutsWithAds)
      return (
        "Broadcasts kept arriving during " +
        this.timeoutsWithAds +
        " direct read timeout(s)."
      );
    if (!this.direct.count)
      return "Broadcasts received. No successful direct reads yet.";
    return (
      "Both paths received data. " +
      (this.advances
        ? "Probe sequence advanced."
        : "Waiting for the measurement sequence to advance.")
    );
  }
}
