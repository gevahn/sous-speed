import {
  advanceWarmCore,
  observedCore,
  tauFor,
  warmFit,
  type Reading,
} from "./Estimator";

// The shank preset has no measured thickness. Use a 2-inch slab until
// enough live data supports a fit. Never train on a simulated reading.
const nominalMM = 50.8;
export class HoldProjection {
  private rows: Reading[] = [];
  private anchor?: { core: number; bath: number; time: number };
  tau = tauFor(nominalMM);
  fitted = false;
  observe(row: Reading) {
    const core = observedCore(row);
    if (!Number.isFinite(row.bath) || !Number.isFinite(row.time)) return;
    this.anchor = { core, bath: row.bath, time: row.time };
    const last = this.rows.at(-1);
    if (last && (row.time - last.time > 45 || row.time < last.time))
      this.rows = [];
    else if (last && row.time - last.time < 15) return;
    this.rows.push(row);
    if (this.rows.length > 13) this.rows.shift();
    // Near equilibrium the temperature difference is too small to
    // distinguish a time constant from probe quantization.
    if (this.rows.length >= 5 && row.bath - core > 2) {
      // The slope changes rapidly during early heating. Use about a minute
      // there and a longer window as the slope gets smaller.
      const fit = warmFit(
        row.bath - core > 10 ? this.rows.slice(-5) : this.rows,
        nominalMM,
      );
      if (fit.good) {
        this.tau = fit.tau;
        this.fitted = true;
      }
    }
  }
  project(time: number, bath: number) {
    const a = this.anchor;
    if (!a || !Number.isFinite(bath) || !Number.isFinite(time)) return;
    if (time <= a.time) return a.core;
    const core = advanceWarmCore(a.core, a.bath, bath, time - a.time, this.tau);
    this.anchor = { core, bath, time };
    return core;
  }
}
