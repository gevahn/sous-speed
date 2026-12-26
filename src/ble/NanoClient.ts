import { Cmd, sensors, value } from "../protocol/nano";
import { temperature, type Unit } from "../temperature";
import type { Request } from "./link";
export class NanoClient {
  unit: number | null = null;
  revision = 0;
  timerEvents: { started?: number; expired?: number } = {};
  observeTimer(raised: number) {
    if (raised & 512) this.timerEvents.started ??= performance.now();
    if (raised & 8192) this.timerEvents.expired ??= performance.now();
  }
  bathScale: Unit | undefined;
  private get scale() {
    if (this.unit === null) throw Error("Unknown units");
    return temperature(this.unit === 1 ? "F" : "C");
  }
  needsScale = false;
  constructor(
    readonly ask: Request,
    private readonly forgetScale?: () => void,
  ) {}
  clearBathScale() {
    this.bathScale = undefined;
    this.forgetScale?.();
  }
  invalidate() {
    this.unit = null;
    this.clearBathScale();
    this.needsScale = false;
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
    return this.scale.toC(n);
  }
  async readings() {
    const rev = this.revision;
    const list = sensors(await this.ask(Cmd.Sensors));
    if (rev !== this.revision) throw Error("Units changed. Verify and retry.");
    const unique = (type: number) => {
      const matches = list.filter((s) => s.type === type);
      if (matches.length > 1) throw Error("Duplicate Nano sensor " + type);
      return matches[0];
    };
    const bath = unique(0);
    if (!bath) throw Error("Missing water sensor");
    // Some Nano readings appear to use display units despite a 0.01 C tag.
    // Never change the interpretation of the other sensors or the setpoint.
    // A cold connection can read motor and faults before units. Keep
    // tagged water provisional until the cooker confirms its mode.
    const ambiguous = bath.unit === 4 && this.unit !== 0;
    // Only reuse a match for the same ambiguous packet format and display mode.
    if (
      this.bathScale &&
      (!ambiguous ||
        (this.bathScale === "C"
          ? bath.reading > 100
          : bath.reading < 32 || bath.reading > 212))
    )
      this.clearBathScale();
    this.needsScale = ambiguous && (this.unit === null || !this.bathScale);
    const water =
      ambiguous &&
      (this.bathScale === "F" || (!this.bathScale && bath.reading >= 32))
        ? temperature("F").toC(bath.reading)
        : bath.reading;
    if (water < -10 || water > 110) throw Error("Check bath reading");
    return {
      water,
      rawDegrees: ambiguous ? bath.reading : undefined,
      fault: list.some(
        (s) => (s.type === 5 || s.type === 6) && s.reading !== 0,
      ),
      motor: unique(7)?.reading,
    };
  }
  async set(c: number, fallback = false) {
    if (this.unit === null) throw Error("Unknown units");
    // Supervisor validates fallback against the original target. A display
    // scale mismatch must not prevent returning from boost to that target.
    if (this.needsScale && !fallback)
      throw Error("Verify the bath display first");
    const raw = Math.floor(this.scale.fromC(c) * 10 + 1e-7);
    if (!(raw >= (this.unit ? 320 : 0) && raw <= (this.unit ? 1970 : 920)))
      throw Error("Out of range");
    await this.ask(Cmd.Set, raw);
  }
}
