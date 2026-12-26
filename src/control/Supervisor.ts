import { NanoClient } from "../ble/NanoClient";
import { Cmd, celsius } from "../protocol/nano";
import { limit, type Setup } from "./Controller";
export class Override extends Error {}
export class Supervisor {
  private epoch = 0;
  fault = false;
  constructor(readonly nano: NanoClient) {}
  cancel() {
    this.epoch++;
  }
  stop() {
    this.cancel();
    return this.nano.ask(Cmd.Stop);
  }
  async apply(
    target: number,
    start: boolean,
    cfg?: Setup,
    fallback = false,
    expected?: number,
  ) {
    const epoch = this.epoch,
      n = this.nano;
    const check = () => {
      if (this.fault || epoch !== this.epoch || (document.hidden && !fallback))
        throw Error("Command cancelled");
    };
    if (
      cfg &&
      !(target >= cfg.target && target <= limit(cfg.target, cfg.boost))
    )
      throw Error("Outside feedback limits");
    if (fallback && (start || !cfg || target !== cfg.target))
      throw Error("Invalid fallback");
    if (!(target >= 0 && target <= celsius(180)))
      throw Error("Target outside limits");
    const { fault, motor } = await n.readings();
    if (fault) {
      this.fault = true;
      await this.stop();
      throw Error("Check water level and cooker");
    }
    if (start && cfg?.calibration && motor !== 0)
      throw new Override("Calibration requires an idle Nano");
    await n.units();
    check();
    const rev = n.revision;
    if (
      expected !== undefined &&
      Math.abs((await n.target()) - expected) > 0.04
    )
      throw new Override("External change");
    check();
    if (n.revision !== rev) throw Error("Unit changed");
    await n.set(target);
    for (let attempt = 0; attempt < 2; attempt++) {
      await n.units();
      const actual = await n.target();
      check();
      if (rev !== n.revision) throw Error("Unit changed");
      if (actual <= target + 1e-6 && target - actual < 0.101) {
        if (start) {
          await n.ask(Cmd.Start);
          check();
        }
        return actual;
      }
    }
    await this.stop();
    throw Error("Setpoint mismatch. Check the Nano before retrying.");
  }
}
