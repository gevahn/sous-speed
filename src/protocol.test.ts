import { expect, it, vi } from "vitest";
import { decode, encode, Frames } from "./protocol/cobs";
import {
  sensor,
  frame,
  integer,
  status,
  Cmd,
  celsius,
  nanoFaults,
  value,
} from "./protocol/nano";
import { temperatures, probe } from "./protocol/probe";
import { Supervisor } from "./control/Supervisor";
import { NanoClient } from "./ble/NanoClient";
const hex = (s: string) =>
  Uint8Array.from(s.split(" "), (x) => parseInt(x, 16));
it("round trips block boundaries and random data", () => {
  for (const length of [0, 1, 253, 254, 255, 508, 1024]) {
    const data = new Uint8Array(length).fill(2);
    expect(decode(encode(data))).toEqual(data);
    for (let i = 0; i < 10; i++) {
      crypto.getRandomValues(data);
      expect(decode(encode(data))).toEqual(data);
    }
  }
  expect(() => decode(hex("03 01"))).toThrow();
  expect(() => decode(hex("00"))).toThrow();
});
it("frames Nano vectors at every split", () => {
  expect(frame(3, integer(655))).toEqual(hex("01 05 03 08 8f 05 00"));
  expect(frame(7, integer(0))).toEqual(hex("01 03 07 08 01 00"));
  const b = frame(5, [10, ...new Uint8Array(60)]);
  for (let i = 0; i <= b.length; i++) {
    const f = new Frames();
    expect([...f.push(b.slice(0, i)), ...f.push(b.slice(i))]).toEqual([
      decode(b.slice(0, -1)),
    ]);
  }
  expect(new Frames().push(frame(7, integer(0)).slice(0, -1), true)).toEqual([
    hex("00 07 08 00"),
  ]);
});
it("separates timer and target flags from Nano protection faults", () => {
  expect(nanoFaults(2 | 4 | 512 | 8192)).toBe("");
  const state = status(hex("00 1b 08 02 10 86 05"));
  expect(status(hex("08 02 10 86 05"))).toEqual(state);
  expect(nanoFaults(state.alerts)).toBe("heater over-temperature");
  expect(nanoFaults(256 | 64)).toBe("motor stuck, triac over-temperature");
});
it("rejects out-of-range protobuf values without wrapping them to a valid unit", () => {
  expect(() => value(hex("08 81 80 80 80 10"))).toThrow();
  expect(value(hex("08 ff ff ff ff ff ff ff ff ff 01"))).toBe(-1);
});
it("decodes Nano status with and without header", () => {
  expect(sensor(hex("08 a8 04 10 00 18 00")).reading).toBe(55.2);
  expect(sensor(hex("08 ac 02 10 02 18 07")).reading).toBe(300);
  for (const header of ["", "00 1b "])
    expect(
      status(hex(header + "0a 07 08 a8 04 10 00 18 00 12 04 08 00 10 20")),
    ).toEqual({ water: 55.2, alerts: 32, previous: 0 });
  expect(() => sensor(hex("08 80"))).toThrow();
  // 32°F must never convert to a false "idle" motor or "no leak".
  expect(() => sensor(hex("08 20 10 07 18 07"))).toThrow();
  expect(() => sensor(hex("08 20 10 07 18 06"))).toThrow();
});
it("unpacks Combustion temperatures, flags and extensions", () => {
  const t = hex("89 00 da 00 d7 0d 07 33 05 d5 18 74 1a");
  temperatures(t).forEach((n, i) =>
    expect(n).toBeCloseTo(
      [-13.15, 67.2, 258.4, 160.55, 225.6, 114.5, 189.75, 22.3][i],
    ),
  );
  const b = new Uint8Array(42);
  b.set(t, 8);
  b[22] = 255;
  expect(probe(b)).toMatchObject({
    core: 0,
    reportedCore: 0,
    low: true,
    surface: 6,
    ambient: 7,
  });
  expect(() => probe(b.slice(0, 29))).toThrow();
});
it("guards manual starts and verifies setpoint before starting", async () => {
  vi.stubGlobal("document", { hidden: false });
  let unit = 1,
    raw = 0,
    mismatch = false;
  const commands: number[] = [];
  const s = new Supervisor(
    new NanoClient(async (cmd, arg) => {
      commands.push(cmd);
      if (cmd === Cmd.Sensors)
        return hex("0a 07 08 a8 04 10 00 18 00 0a 06 08 00 10 02 18 07");
      if (cmd === Cmd.Set) raw = arg!;
      return Uint8Array.from(
        integer(cmd === Cmd.Units ? unit : mismatch ? 500 : raw),
      );
    }),
  );
  await expect(s.apply(celsius(181), true)).rejects.toThrow();
  expect(commands).toEqual([]);
  await s.apply(57, true);
  expect(raw).toBe(1346);
  expect(commands.at(-1)).toBe(Cmd.Start);
  unit = 0;
  await expect(s.apply(55, true)).rejects.toThrow();
  expect(raw).toBe(1346);
  mismatch = true;
  await expect(s.apply(55, true)).rejects.toThrow();
  expect(commands.slice(-2)).toEqual([Cmd.Target, Cmd.Stop]);
  vi.unstubAllGlobals();
});
it("sends stop on water faults and blocks unsafe requests", async () => {
  vi.stubGlobal("document", { hidden: false });
  const cmds: Cmd[] = [];
  const s = new Supervisor(
    new NanoClient(async (cmd) => {
      cmds.push(cmd);
      return hex("0a 07 08 a8 04 10 00 18 00 0a 06 08 01 10 03 18 05");
    }),
  );
  const cfg = { target: 55, boost: 15, cooling: 1 };
  await expect(s.apply(65, true, cfg)).rejects.toThrow();
  await expect(s.apply(56, false, cfg, true)).rejects.toThrow();
  expect(cmds).toEqual([]);
  await expect(s.apply(55, true, cfg)).rejects.toThrow();
  expect(cmds).toEqual([Cmd.Sensors, Cmd.Stop]);
  expect(s.fault).toBe(true);
  vi.unstubAllGlobals();
});
