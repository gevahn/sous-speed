// Approximate warning thresholds, independent of thermometer readings.
// Require sustained weak reception and a stronger signal to clear the alert.
export class ProbeSignal {
  private low = false;
  private count = 0;
  private last?: number;
  private since = 0;
  constructor(private change: (low: boolean, rssi?: number) => void) {}
  clear() {
    this.last = undefined;
    this.count = 0;
    if (this.low) {
      this.low = false;
      this.change(false);
    }
  }
  expire(now: number) {
    if (this.last !== undefined && now - this.last >= 15000) this.clear();
  }
  receive(now: number, rssi?: number) {
    this.expire(now);
    if (
      rssi === undefined ||
      !Number.isFinite(rssi) ||
      rssi < -127 ||
      rssi >= 0
    )
      return;
    this.last = now;
    const crossing = this.low ? rssi >= -74 : rssi <= -80;
    if (!crossing) {
      this.count = 0;
      return;
    }
    if (!this.count++) this.since = now;
    if (this.count >= 3 && now - this.since >= 3000) {
      this.count = 0;
      this.low = !this.low;
      this.change(this.low, rssi);
    }
  }
}
