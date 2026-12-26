import { Cmd, celsius, fahrenheit, sensors, value } from "../protocol/nano";
import type { Request } from "./link";
export class NanoClient {
  unit: number | null = null;
  revision = 0;
  constructor(readonly ask: Request) {}
  invalidate() {
    this.unit = null;
    this.revision++;
  }
  async units() {
    const rev = this.revision,
      unit = value(await this.ask(Cmd.Units));
    if (rev !== this.revision || ![0, 1].includes(unit)) {
      this.invalidate();
      throw Error("Check cooker units");
    }
    if (this.unit !== null && unit !== this.unit) {
      this.invalidate();
      throw Error("Units changed. Verify and retry.");
    }
    this.unit = unit;
  }
  async target() {
    const rev = this.revision,
      n = value(await this.ask(Cmd.Target)) / 10;
    if (
      this.unit === null ||
      rev !== this.revision ||
      n < (this.unit ? 32 : 0) ||
      n > (this.unit ? 197 : 92)
    )
      throw Error("Unexpected setpoint");
    return this.unit ? celsius(n) : n;
  }
  async readings() {
    const list = sensors(await this.ask(Cmd.Sensors));
    const find = (type: number) => list.find((s) => s.type === type)?.reading;
    const water = find(0);
    if (water === undefined || water < -10 || water > 110)
      throw Error("Check bath reading");
    return { water, fault: !!(find(5) || find(6)), motor: find(7) };
  }
  async set(c: number) {
    if (this.unit === null) throw Error("Unknown units");
    const raw = Math.floor((this.unit ? fahrenheit(c) : c) * 10 + 1e-7);
    if (!(raw >= (this.unit ? 320 : 0) && raw <= (this.unit ? 1970 : 920)))
      throw Error("Out of range");
    await this.ask(Cmd.Set, raw);
  }
}
