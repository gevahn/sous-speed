import { NanoClient } from "../ble/NanoClient";
import { Cmd, celsius } from "../protocol/nano";
import { limit, type Setup } from "./Controller";
import { cap } from "./Planner";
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
      !(
        target >= cfg.target &&
        target <=
          (fallback
            ? cfg.target
            : cfg.calibration
              ? limit(cfg.target, cfg.boost)
              : cap(cfg))
      )
    )
      throw Error("Outside feedback limits");
    if (fallback && (start || !cfg || target !== cfg.target))
      throw Error("Invalid fallback");
    if (!(target >= 0 && target <= celsius(180)))
      throw Error("Target outside limits");
    check();
    const readMotor = async () => {
      const { fault, motor } = await n.readings();
      if (fault) {
        this.fault = true;
        await this.stop();
        throw Error("Check water level and cooker");
      }
      check();
      return motor;
    };
    const unknownUnit = n.unit === null,
      rev = n.revision;
    let motor = await readMotor();
    check();
    await n.units();
    check();
    // A cold connection cannot resolve ambiguous bath packets until units are known.
    if (unknownUnit) motor = await readMotor();
    if (!fallback && n.needsScale)
      throw Error("Verify the Nano bath display first.");
    if (start && motor !== 0)
      throw new Override("Wait for an idle Nano before starting.");
    if (!start && cfg && !fallback) {
      if (motor === 0) throw new Override("Nano motor stopped.");
      if (motor === undefined || !(motor > 0))
        throw Error("Missing Nano motor reading");
    }
    check();
    if (expected !== undefined) {
      const previous = await n.target();
      check();
      if (!(Math.abs(previous - expected) <= 0.04))
        throw new Override(
          "Nano setpoint changed manually. Confirm before continuing.",
        );
    }
    if (n.revision !== rev) throw Error("Unit changed");
    await n.set(target, fallback);
    check();
    for (let attempt = 0; attempt < 2; attempt++) {
      await n.units();
      check();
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
