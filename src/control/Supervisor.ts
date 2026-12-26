import { NanoClient } from "../ble/NanoClient";
import { Cmd, celsius } from "../protocol/nano";
// Manual water test only. The requested target is also the hard ceiling (zero boost).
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
  async apply(target: number, start: boolean) {
    const epoch = this.epoch,
      n = this.nano;
    const check = () => {
      if (this.fault || epoch !== this.epoch || document.hidden)
        throw Error("Command cancelled");
    };
    if (!(target >= 0 && target <= celsius(180)))
      throw Error("Target outside limits");
    const { fault } = await n.readings();
    if (fault) {
      this.fault = true;
      await this.stop();
      throw Error("Check water level and cooker");
    }
    await n.units();
    check();
    const rev = n.revision;
    await n.set(target);
    for (let attempt = 0; attempt < 2; attempt++) {
      await n.units();
      const actual = await n.target();
      check();
      if (rev !== n.revision) throw Error("Unit changed");
      if (actual <= target + 1e-6 && target - actual < 0.101) {
        if (start) await n.ask(Cmd.Start);
        return actual;
      }
    }
    await this.stop();
    throw Error("Setpoint mismatch. Check the Nano before retrying.");
  }
}
