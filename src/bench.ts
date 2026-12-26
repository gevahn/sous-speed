import {
  benchTarget,
  benchLower,
  rampTarget,
  type Temperature,
} from "./temperature";
import type { BenchKind } from "./hardware";
import type { Supervisor } from "./control/Supervisor";
import { Cmd, value } from "./protocol/nano";

export async function testCooker(
  c: Supervisor,
  kind: BenchKind,
  signal: AbortSignal,
  display: () => Temperature,
  status: (s: string) => void,
  update: (t: number, motor: number, water: number) => void,
) {
  const n = c.nano,
    revision = n.revision;
  function check() {
    if (signal.aborted || document.hidden || revision !== n.revision || c.fault)
      throw Error("Test interrupted.");
  }
  async function wait(ms: number) {
    check();
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener("abort", finish, { once: true });
    });
    check();
  }
  async function read(expected?: number) {
    check();
    const r = await n.readings();
    if (r.fault) {
      c.fault = true;
      throw Error("Water fault.");
    }
    await n.units();
    const t = await n.target();
    check();
    if (r.motor === undefined) throw Error("Missing motor speed.");
    if (expected !== undefined && Math.abs(expected - t) > 0.04)
      throw Error("Unexpected Nano setpoint.");
    bath = r.water;
    update(t, r.motor, r.water);
    return r.motor;
  }
  let bath = 0;
  let started = false,
    detail = "";
  try {
    if ((await read()) !== 0) throw Error("Motor already running.");
    check();
    if (value(await n.ask(Cmd.Minutes)) !== 0)
      throw Error("Clear the existing timer on the Nano first.");
    check();
    started = true;
    status("Starting at " + display().format(benchTarget) + "…");
    let expected = await c.apply(benchTarget, true);
    await wait(3500);
    const motor = await read(expected);
    if (motor <= 0) throw Error("Motor did not start.");
    const evidence = [display().format(expected) + " · motor " + motor];
    if (kind === "changes") {
      for (const target of [benchLower, benchTarget]) {
        status(
          "Motor running · checking " +
            display().format(expected) +
            " before changing to " +
            display().format(target),
        );
        await wait(7000);
        if ((await read(expected)) <= 0)
          throw Error("Motor stopped before setpoint change.");
        check();
        expected = await c.apply(target, false, undefined, false, expected);
        status("Read back " + display().format(expected) + " · checking motor");
        const after = await read(expected);
        await wait(3500);
        const delayed = await read(expected);
        if (after <= 0 || delayed <= 0)
          throw Error("Motor stopped during the change.");
        evidence.push(
          display().format(expected) + " · motor " + after + " then " + delayed,
        );
      }
      detail = evidence.join(" → ");
    } else if (kind === "ramp") {
      const warm = Date.now();
      while (Math.abs(bath - benchTarget) > 0.4) {
        status(
          "Waiting for " +
            display().format(benchTarget) +
            " · bath " +
            display().format(bath),
        );
        if (Date.now() - warm >= 1200000) throw Error("Warm-up timed out.");
        await wait(5000);
        if ((await read(expected)) <= 0) throw Error("Motor stopped.");
      }
      const origin = Date.now(),
        rows: string[] = [];
      let previous = bath,
        jump = 0,
        lag = 0;
      for (let step = 1; step <= 20; step++) {
        for (let k = 0; k < 6; k++) {
          const due = origin + ((step - 1) * 6 + k + 1) * 5000;
          await wait(Math.max(0, due - Date.now()));
          if ((await read(expected)) <= 0)
            throw Error("Motor stopped during ramp.");
          if (Date.now() - due > 9000) throw Error("Ramp sampling delayed.");
          jump = Math.max(jump, Math.abs(bath - previous) * 1.8);
          previous = bath;
          lag = Math.max(lag, (bath - expected) * 1.8);
          rows.push(
            [
              Math.round((Date.now() - origin) / 1000),
              expected.toFixed(2),
              bath.toFixed(2),
            ].join(","),
          );
          status(
            "Ramp " +
              step +
              "/20 · bath " +
              display().format(bath) +
              " · max lag " +
              display().difference(lag / 1.8),
          );
        }
        check();
        expected = await c.apply(
          rampTarget(step),
          false,
          undefined,
          false,
          expected,
        );
      }
      if ((await read(expected)) <= 0)
        throw Error("Motor stopped at final step.");
      detail =
        (jump > 0.5
          ? "Abrupt changes"
          : lag > 1
            ? "Lagging"
            : "Smooth within screening limits") +
        " · largest sample change " +
        display().difference(jump / 1.8, 2) +
        " · peak lag " +
        display().difference(lag / 1.8, 2) +
        " · final readback " +
        display().format(expected, 2) +
        "\nsecond,setC,bathC\n" +
        rows.join("\n");
    } else {
      check();
      await n.ask(Cmd.Timer, 1);
      const start = Date.now();
      if (value(await n.ask(Cmd.Minutes)) !== 1)
        throw Error("One-minute timer not confirmed.");
      for (;;) {
        status(
          "Timer set · waiting for expiry · " +
            Math.floor((Date.now() - start) / 1000) +
            " s elapsed",
        );
        await wait(5000);
        const left = value(await n.ask(Cmd.Minutes));
        const speed = await read(expected);
        const elapsed = Math.round((Date.now() - start) / 1000);
        if (left === 0) {
          if (elapsed < 45)
            throw Error("Timer cleared early after " + elapsed + " seconds.");
          detail =
            display().format(expected) +
            " · Timer read 1 → 0 min after " +
            elapsed +
            " s · motor " +
            speed +
            " at zero (" +
            (speed > 0 ? "running" : "stopped") +
            ")";
          break;
        }
        if (speed <= 0 || left !== 1 || elapsed >= 600)
          throw Error("Timer expiry could not be verified.");
      }
    }
  } finally {
    if (started && !signal.aborted) {
      status("Requesting Stop…");
      await c.stop();
    }
  }
  await wait(2500);
  if ((await read()) !== 0)
    throw Error("Motor still running. Stop at the Nano.");
  check();
  return detail + " · motor stopped after test";
}
