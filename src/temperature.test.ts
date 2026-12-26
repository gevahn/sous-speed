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

it("does not interpret a pending bath reading across a unit change", async () => {
  const water = [...integer(6000), 16, 4, 24, 0];
  const nano = new NanoClient(async () =>
    Uint8Array.from([10, water.length, ...water]),
  );
  nano.unit = 1;
  nano.bathScale = "F";
  const reading = nano.readings();
  nano.invalidate();
  await expect(reading).rejects.toThrow("Units changed");
});
it("allows only fallback with verified setpoint units and provisional bath scale", async () => {
  const water = [...integer(14000), 16, 4, 24, 0];
  const writes: number[] = [];
  const nano = new NanoClient(async (cmd, arg) => {
    if (cmd === Cmd.Set) writes.push(arg!);
    return Uint8Array.from(
      cmd === Cmd.Units ? integer(1) : [10, water.length, ...water],
    );
  });
  expect((await nano.readings()).water).toBe(60);
  expect(nano.needsScale).toBe(true);
  await expect(nano.set(55, true)).rejects.toThrow("Unknown units");
  await nano.units();
  await nano.readings();
  await expect(nano.set(60)).rejects.toThrow("Verify");
  await nano.set(55, true);
  expect(writes).toEqual([1310]);
});
it("cannot mask a water fault or accept conflicting water or motor sensors", async () => {
  const sensor = (raw: number, tag: number, type: number) => {
    const entry = [...integer(raw), 16, tag, 24, type];
    return [10, entry.length, ...entry];
  };
  const water = sensor(6000, 4, 0);
  const read = (...extra: number[][]) =>
    new NanoClient(async () =>
      Uint8Array.from([...water, ...extra.flat()]),
    ).readings();
  expect((await read(sensor(0, 3, 5), sensor(1, 3, 5))).fault).toBe(true);
  await expect(read(water)).rejects.toThrow("Duplicate Nano sensor");
  await expect(read(sensor(0, 2, 7), sensor(1500, 2, 7))).rejects.toThrow(
    "Duplicate Nano sensor",
  );
});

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
