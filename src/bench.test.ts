import { it, expect, vi, afterEach } from "vitest";
import { testCooker } from "./bench";
import { temperature } from "./temperature";
import { NanoClient } from "./ble/NanoClient";
import { Supervisor } from "./control/Supervisor";
import { Cmd, integer } from "./protocol/nano";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function run(mode: "expiry" | "motor" | "silent" | "timeout" | "early") {
  vi.useFakeTimers();
  vi.stubGlobal("document", { hidden: false });
  let motor = 0,
    armed = false,
    reads = 0;
  const trace: string[] = [];
  const stop = vi.fn();
  const client = new NanoClient(async (cmd) => {
    if (cmd === Cmd.Start) motor = 150;
    if (cmd === Cmd.Stop) {
      stop();
      motor = 0;
    }
    if (cmd === Cmd.Timer) {
      armed = true;
      client.observeTimer(512);
      if (mode === "expiry") setTimeout(() => client.observeTimer(8192), 60000);
      if (mode === "motor" || mode === "early")
        setTimeout(
          () => {
            motor = 0;
          },
          mode === "early" ? 5000 : 60000,
        );
    }
    if (cmd === Cmd.Minutes)
      return Uint8Array.from(integer(armed && reads++ === 0 ? 1 : 0));
    if (cmd === Cmd.Sensors) {
      if (armed && mode === "timeout") throw Error("Nano Sensors timed out");
      const sensor = (value: number, type: number) => {
        const fields = [...integer(value), 16, type === 7 ? 2 : 0, 24, type];
        return [10, fields.length, ...fields];
      };
      return Uint8Array.from([...sensor(600, 0), ...sensor(motor, 7)]);
    }
    return Uint8Array.from(integer(cmd === Cmd.Target ? 600 : 0));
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
  return { stop, result, trace };
}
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
] as const)("fails closed on %s", async (mode, message) => {
  const { stop, result } = run(mode);
  await vi.advanceTimersByTimeAsync(90000);
  expect(await result).toContain(message);
  expect(stop).toHaveBeenCalledTimes(1);
});
