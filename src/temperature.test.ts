import { expect, it } from "vitest";
import { NanoClient } from "./ble/NanoClient";
import { Cmd, integer } from "./protocol/nano";
import { probe } from "./protocol/probe";
import {
  celsius,
  benchLower,
  benchTarget,
  rampTarget,
  temperature,
} from "./temperature";

it.each([0, 1])(
  "normalizes probe and Nano temperatures and writes native targets for Nano unit %i",
  async (unit) => {
    const writes: number[] = [];
    const nano = new NanoClient(async (cmd, arg) => {
      if (cmd === Cmd.Set) writes.push(arg!);
      if (cmd === Cmd.Sensors) {
        const data = [...integer(unit ? 14000 : 6000), 16, 4, 24, 0];
        return Uint8Array.from([10, data.length, ...data]);
      }
      return Uint8Array.from(
        integer(cmd === Cmd.Units ? unit : writes.at(-1)!),
      );
    });
    await nano.units();
    if (unit) nano.bathScale = "F";
    const bath = (await nano.readings()).water;
    const frame = new Uint8Array(30);
    new DataView(frame.buffer).setUint16(8, 1600, true);
    expect(probe(frame).t[0]).toBe(bath);
    expect(temperature("F").format(bath)).toBe("140.0°F");
    expect(temperature("C").format(bath)).toBe("60.0°C");
    expect(temperature("F").difference(1)).toBe("1.8°F");
    for (const t of [
      benchTarget,
      benchLower,
      benchTarget,
      rampTarget(20),
      celsius(145),
      celsius(120),
    ]) {
      await nano.set(t);
      const actual = await nano.target();
      expect(actual).toBeLessThanOrEqual(t + 1e-7);
      expect(t - actual).toBeLessThan(0.101);
    }
    expect(writes).toEqual(
      unit
        ? [1400, 1382, 1400, 1360, 1450, 1200]
        : [600, 590, 600, 577, 627, 488],
    );
  },
);

it.each([
  { display: 0, tag: 4, raw: 6000, ambiguous: false },
  { display: 1, tag: 5, raw: 14000, ambiguous: false },
  { display: 1, tag: 4, raw: 2200, ambiguous: true },
])(
  "forgets incompatible saved bath units for %o",
  async ({ display, tag, raw, ambiguous }) => {
    let forgotten = false;
    const data = [...integer(raw), 16, tag, 24, 0];
    const nano = new NanoClient(
      async (cmd) =>
        Uint8Array.from(
          cmd === Cmd.Units ? integer(display) : [10, data.length, ...data],
        ),
      () => {
        forgotten = true;
      },
    );
    nano.bathScale = "F";
    await nano.units();
    await nano.readings();
    expect(forgotten).toBe(true);
    expect(nano.bathScale).toBeUndefined();
    expect(nano.needsScale).toBe(ambiguous);
  },
);
