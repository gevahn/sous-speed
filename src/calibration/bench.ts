import {
  benchTarget,
  benchLower,
  rampTarget,
  type Temperature,
} from "../temperature";
import type { BenchKind } from "./hardware";
import { Override, type Supervisor } from "../control/Supervisor";
import { Cmd, value } from "../protocol/nano";

export async function testCooker(
  c: Supervisor,
  kind: BenchKind,
  signal: AbortSignal,
  display: () => Temperature,
  status: (s: string) => void,
  trace: (s: string) => void,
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
    check();
    if (r.fault) {
      c.fault = true;
      throw Error("Water fault.");
    }
    if (n.needsScale) throw Error("Verify the bath display first.");
    await n.units();
    check();
    const t = await n.target();
    check();
    trace(
      "Bath " +
        display().format(r.water) +
        " · set " +
        display().format(t) +
        " · motor " +
        (r.motor ?? "unknown"),
    );
    if (r.motor === undefined || !(r.motor >= 0))
      throw Error("Missing or invalid motor speed.");
    if (expected !== undefined && Math.abs(expected - t) > 0.04)
      throw Error("Unexpected Nano setpoint.");
    bath = r.water;
    setpoint = t;
    update(t, r.motor, r.water);
    return r.motor;
  }
  async function remaining() {
    check();
    const minutes = value(await n.ask(Cmd.Minutes));
    check();
    trace("Timer readback " + minutes + " min");
    return minutes;
  }
  const apply = (target: number, start: boolean, previous: number) =>
    c.apply(
      target,
      start,
      { calibration: true, target, boost: 0, cooling: 0 },
      false,
      previous,
    );
  let failure = "";
  let bath = 0,
    setpoint = 0;
  let started = false,
    detail = "";
  try {
    if ((await read()) !== 0) throw Error("Motor already running.");
    check();
    if ((await remaining()) !== 0)
      throw Error("Clear the existing timer on the Nano first.");
    check();
    started = true;
    status("Starting at " + display().format(benchTarget) + "…");
    // Re-check idle and the original target at the write boundary. A physical
    // start or adjustment during preflight belongs to the operator.
    let expected: number;
    try {
      expected = await apply(benchTarget, true, setpoint);
    } catch (error) {
      if (error instanceof Override) started = false;
      throw error;
    }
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
        expected = await apply(target, false, expected);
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
      const warm = performance.now();
      while (Math.abs(bath - benchTarget) > 0.4) {
        status(
          "Waiting for " +
            display().format(benchTarget) +
            " · bath " +
            display().format(bath),
        );
        if (performance.now() - warm >= 1200000)
          throw Error("Warm-up timed out.");
        await wait(5000);
        if ((await read(expected)) <= 0) throw Error("Motor stopped.");
      }
      const origin = performance.now(),
        rows: string[] = [];
      let previous = bath,
        jump = 0,
        lag = 0;
      for (let step = 1; step <= 20; step++) {
        check();
        expected = await apply(rampTarget(step), false, expected);
        for (let k = 0; k < 6; k++) {
          const due = origin + ((step - 1) * 6 + k + 1) * 5000;
          await wait(Math.max(0, due - performance.now()));
          if ((await read(expected)) <= 0)
            throw Error("Motor stopped during ramp.");
          if (performance.now() - due > 9000)
            throw Error("Ramp sampling delayed.");
          jump = Math.max(jump, Math.abs(bath - previous) * 1.8);
          previous = bath;
          lag = Math.max(lag, (bath - expected) * 1.8);
          rows.push(
            [
              Math.round((performance.now() - origin) / 1000),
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
      }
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
      n.timerEvents = {};
      const events = n.timerEvents;
      const start = performance.now();
      await n.ask(Cmd.Timer, 1);
      check();
      const initial = await remaining();
      if (initial === 0 && events.started === undefined) {
        // The countdown notification may arrive after the readback.
        status("Waiting for the Nano to confirm timer start…");
        await wait(5000);
      }
      if (initial !== 1 && !(initial === 0 && events.started !== undefined))
        throw Error(
          "Requested 1 min but Nano returned " +
            initial +
            " min without confirming the timer.",
        );
      let zeroAt: number | undefined =
        initial === 0 ? performance.now() : undefined;
      for (;;) {
        const elapsed = Math.floor((performance.now() - start) / 1000);
        status(
          (zeroAt === undefined
            ? "Timer set"
            : "Under 1 minute · seconds may remain") +
            " · waiting for expiry · " +
            elapsed +
            " s elapsed",
        );
        await wait(5000);
        const left = await remaining();
        check();
        const speed = await read(expected);
        const now = performance.now();
        const seconds = Math.round((now - start) / 1000);
        if (left !== 0 && left !== 1)
          throw Error(
            "Unexpected timer reading " +
              left +
              " min after " +
              seconds +
              " s.",
          );
        if (left === 0 && zeroAt === undefined) {
          zeroAt = now;
          trace(
            "First zero after " + seconds + " s · checking expiry and motor",
          );
        }
        // A whole-minute timer can return zero throughout its last minute.
        // Anchor to the countdown event when available, since heating can delay it.
        const countdown = events.started ?? start;
        const expired = events.expired !== undefined;
        if (events.expired !== undefined && events.expired - countdown < 55000)
          throw Error("Nano reported early timer expiry.");
        if (
          left === 0 &&
          (expired || (speed === 0 && now - countdown >= 55000))
        ) {
          detail =
            display().format(expected) +
            (initial === 1
              ? " · Timer read 1 → 0 min"
              : " · Timer start confirmed, read 0 min") +
            " · " +
            (expired
              ? "Nano reported expiry"
              : "motor stopped without expiry alert") +
            " after " +
            seconds +
            " s · motor " +
            speed +
            (speed > 0 ? " (running)" : " (stopped)");
          trace(detail);
          break;
        }
        if (speed <= 0)
          throw Error(
            "Motor stopped before confirmed expiry · timer " +
              left +
              " min, elapsed " +
              seconds +
              " s.",
          );
        const limitFrom = events.started ?? zeroAt;
        if (limitFrom !== undefined && now - limitFrom >= 75000)
          throw Error(
            "Expiry unconfirmed. No expiry alert or motor stop within 75 seconds.",
          );
        if (now - start >= 600000)
          throw Error("Timer did not expire in 10 minutes.");
      }
    }
  } catch (e) {
    failure = String(e);
    trace("Test interrupted · " + failure);
    throw e;
  } finally {
    if (started && !signal.aborted) {
      const reason = detail ? "test complete" : "test interrupted";
      trace("App requesting Stop · " + reason);
      status("Requesting Stop · " + reason);
      try {
        await c.stop();
        trace("Stop acknowledged");
      } catch (e) {
        throw Error(
          (failure ? failure + " " : "") +
            "Stop unconfirmed (" +
            String(e) +
            "). Check the Nano controls.",
        );
      }
    }
  }
  await wait(2500);
  if ((await read()) !== 0)
    throw Error("Motor still running. Stop at the Nano.");
  check();
  return detail + " · motor stopped after test";
}
