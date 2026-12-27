// Differences in °C. T8 is the handle, T7 is its nearest neighbor.
// Learn their offsets at equilibrium. A warmer bath alone must never trip this.
const F = 1 / 1.8;
export class ImmersionWatch {
  private last?: number;
  private start?: number;
  private baseline?: number[];
  private since?: number;
  private recovery?: number;
  alerted = false;
  interrupt() {
    this.last = this.start = this.since = this.recovery = undefined;
  }
  observe(at: number, bath: number, core: number, sensors: readonly number[]) {
    const end = [sensors[6], sensors[7]];
    if (!end.every((t) => Number.isFinite(t) && t >= 0 && t <= 100)) {
      this.interrupt();
      return;
    }
    if (at === this.last) return;
    if (this.last !== undefined && (at < this.last || at - this.last > 10000))
      this.interrupt();
    this.last = at;
    const ref = Math.min(bath, core);
    const offsets = end.map((t) => ref - t);
    const settled =
      Math.abs(bath - core) <= 2 * F &&
      end.every((t) => Math.abs(bath - t) <= 3 * F);
    if (!this.baseline) {
      if (!settled) {
        this.start = undefined;
        return;
      }
      this.start ??= at;
      if (at - this.start >= 120000)
        this.baseline = end.map((t) => Math.max(0, bath - t));
      return;
    }
    const [shaft, handle] = offsets.map((d, i) => d - this.baseline![i]);
    if (this.alerted) {
      if (!settled || Math.max(shaft, handle) > 1.5 * F)
        this.recovery = undefined;
      else {
        this.recovery ??= at;
        if (at - this.recovery >= 60000) {
          this.alerted = false;
          this.recovery = undefined;
          return {
            alarm: false,
            message: "T7 and T8 are tracking the bath again.",
          };
        }
      }
      return;
    }
    const suspect =
      (handle >= 3 * F && shaft >= 2 * F) || handle >= 6 * F || shaft >= 6 * F;
    if (!suspect) {
      this.since = undefined;
      return;
    }
    this.since ??= at;
    if (at - this.since < 30000) return;
    this.alerted = true;
    this.since = undefined;
    return {
      alarm: true,
      message:
        "Possible floating bag. " +
        (handle >= shaft ? "T8 (handle)" : "T7") +
        " is cooler than the bath and core. Check that the meat is fully submerged and the probe hasn't shifted. Timing continues.",
    };
  }
}
