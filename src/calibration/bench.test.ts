import { it, expect, vi, afterEach } from "vitest";
import { testCooker } from "./bench";
import { temperature } from "../temperature";
import { NanoClient } from "../ble/NanoClient";
import { Supervisor } from "../control/Supervisor";
import { Cmd, integer } from "../protocol/nano";
import { simulator } from "../sim/devices";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("samples every ramp step through the final 30 seconds before stopping", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { hidden: false });
  const sim = simulator(() => {});
  const client = new NanoClient(sim.ask);
  const clock = setInterval(() => sim.advance(), 1000);
  try {
    const result = testCooker(
      new Supervisor(client),
      "ramp",
      new AbortController().signal,
      () => temperature("F"),
      () => {},
      () => {},
      () => {},
    );
    await vi.advanceTimersByTimeAsync(760000);
    const rows = (await result).split("\n").slice(2);
    expect(rows).toHaveLength(120);
    expect(rows.slice(-6).map((row) => row.split(",")[1])).toEqual(
      Array(6).fill("57.70"),
    );
    expect(rows[119]).toMatch(/^600,57\.70,/);
    expect((await client.readings()).motor).toBe(0);
  } finally {
    clearInterval(clock);
  }
});
function run(
  mode:
    | "expiry"
    | "motor"
    | "silent"
    | "timeout"
    | "early"
    | "delayed"
    | "unarmed"
    | "manualStart"
    | "manualChange",
) {
  vi.useFakeTimers();
  vi.stubGlobal("document", { hidden: false });
  let motor = 0,
    armed = false,
    reads = 0;
  const trace: string[] = [];
  const stop = vi.fn();
  const writes: Cmd[] = [];
  let preflight = true;
  const client = new NanoClient(async (cmd) => {
    if (
      cmd === Cmd.Start ||
      cmd === Cmd.Set ||
      cmd === Cmd.Timer ||
      cmd === Cmd.Stop
    )
      writes.push(cmd);
    if (cmd === Cmd.Start) motor = 150;
    if (cmd === Cmd.Stop) {
      stop();
      motor = 0;
    }
    if (cmd === Cmd.Timer) {
      armed = true;
      if (mode === "delayed") {
        setTimeout(() => client.observeTimer(512), 1500);
        setTimeout(() => client.observeTimer(8192), 61500);
      } else if (mode !== "unarmed") client.observeTimer(512);
      if (mode === "expiry") setTimeout(() => client.observeTimer(8192), 60000);
      if (mode === "motor" || mode === "early")
        setTimeout(
          () => {
            motor = 0;
          },
          mode === "early" ? 5000 : 60000,
        );
    }
    if (cmd === Cmd.Minutes) {
      preflight = false;
      if (mode === "manualStart") motor = 150;
      if (mode === "delayed" || mode === "unarmed")
        return Uint8Array.from(integer(0));
      return Uint8Array.from(integer(armed && reads++ === 0 ? 1 : 0));
    }
    if (cmd === Cmd.Sensors) {
      if (armed && mode === "timeout") throw Error("Nano Sensors timed out");
      const sensor = (value: number, type: number) => {
        const fields = [...integer(value), 16, type === 7 ? 2 : 0, 24, type];
        return [10, fields.length, ...fields];
      };
      return Uint8Array.from([...sensor(600, 0), ...sensor(motor, 7)]);
    }
    return Uint8Array.from(
      integer(
        cmd === Cmd.Target
          ? mode === "manualChange" && !preflight
            ? 550
            : 600
          : 0,
      ),
    );
  });
  const result = testCooker(
    new Supervisor(client),
    "timer",
    new AbortController().signal,
    () => temperature("F"),
    () => {},
    (line) => trace.push(line),
    () => {},
  ).catch((e) => String(e));
  return { stop, result, trace, writes };
}
it.each(["manualStart", "manualChange"] as const)(
  "leaves a %s during preflight alone",
  async (mode) => {
    const { result, writes } = run(mode);
    await vi.advanceTimersByTimeAsync(90000);
    expect(await result).toMatch(/idle Nano|setpoint changed manually/);
    expect(writes).toEqual([]);
  },
);
it("waits for a late countdown notification after an initial zero", async () => {
  const { result, stop } = run("delayed");
  await vi.advanceTimersByTimeAsync(73000);
  expect(await result).toContain("Timer start confirmed, read 0 min");
  expect(stop).toHaveBeenCalledTimes(1);
});
it.each(["expiry", "motor"] as const)(
  "does not stop on a zero minute read before %s",
  async (mode) => {
    const { stop, result, trace } = run(mode);
    await vi.advanceTimersByTimeAsync(12000);
    expect(trace.join(" ")).toContain("First zero");
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(57000);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(await result).toContain(
      mode === "expiry"
        ? "Nano reported expiry"
        : "motor stopped without expiry alert",
    );
  },
);
it.each([
  ["silent", "Expiry unconfirmed"],
  ["timeout", "Nano Sensors timed out"],
  ["early", "Motor stopped before confirmed expiry"],
  ["unarmed", "without confirming the timer"],
] as const)("fails closed on %s", async (mode, message) => {
  const { stop, result } = run(mode);
  await vi.advanceTimersByTimeAsync(90000);
  expect(await result).toContain(message);
  expect(stop).toHaveBeenCalledTimes(1);
});
