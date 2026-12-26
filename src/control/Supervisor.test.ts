import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NanoClient } from "../ble/NanoClient";
import { Cmd } from "../protocol/nano";
import { Override, Supervisor } from "./Supervisor";
import { cap } from "./Planner";

const cfg = { target: 55, boost: 18, cooling: 0.3 };
beforeEach(() => {
  vi.stubGlobal("document", { hidden: false });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function harness(motor?: number) {
  const nano = {
    unit: 0,
    revision: 0,
    needsScale: false,
    readings: vi.fn(async () => ({ fault: false, motor })),
    units: vi.fn(async () => {}),
    target: vi.fn(async () => 55),
    set: vi.fn(async () => {}),
    ask: vi.fn(async (_cmd: Cmd) => {}),
  };
  const supervisor = new Supervisor(nano as unknown as NanoClient);
  return { nano, supervisor };
}

it.each([undefined, 300, -1])(
  "blocks manual and automatic starts unless freshly idle (motor %s)",
  async (motor) => {
    const { nano, supervisor } = harness(motor);
    await expect(supervisor.apply(55, true)).rejects.toBeInstanceOf(Override);
    await expect(supervisor.apply(55, true, cfg)).rejects.toBeInstanceOf(
      Override,
    );
    expect(nano.set).not.toHaveBeenCalled();
    expect(nano.ask).not.toHaveBeenCalled();
  },
);
it.each([undefined, 0, -1])(
  "requires a fresh positive motor speed for automatic updates (motor %s)",
  async (motor) => {
    const { nano, supervisor } = harness(motor);
    await expect(supervisor.apply(56, false, cfg)).rejects.toThrow(/motor/);
    expect(nano.set).not.toHaveBeenCalled();
  },
);
it("honors cooling, steak and calibration limits independently", async () => {
  const { nano, supervisor } = harness(0);
  for (const setup of [cfg, { ...cfg, cooling: 2, steak: true }]) {
    await expect(
      supervisor.apply(cap(setup) + 0.01, true, setup),
    ).rejects.toThrow(/limits/);
  }
  expect(nano.readings).not.toHaveBeenCalled();
  const calibration = {
    target: 50,
    boost: 25,
    cooling: 0.3,
    calibration: true,
  };
  nano.target.mockResolvedValue(60);
  await supervisor.apply(60, true, calibration);
  expect(nano.ask).toHaveBeenCalledWith(Cmd.Start);
});
it("requires verified units for writes but allows a final-target fallback without restart", async () => {
  const { nano, supervisor } = harness(0);
  nano.needsScale = true;
  await expect(supervisor.apply(55, true, cfg)).rejects.toThrow(/display/);
  expect(nano.set).not.toHaveBeenCalled();
  await supervisor.apply(55, false, cfg, true);
  expect(nano.set).toHaveBeenCalledWith(55, true);
  expect(nano.ask).not.toHaveBeenCalled();
});
it("prevents a cancelled write from queuing any verification or start commands", async () => {
  const { nano, supervisor } = harness(0);
  nano.set.mockImplementation(async () => {
    await supervisor.stop();
  });
  await expect(supervisor.apply(55, true, cfg)).rejects.toThrow(/cancelled/);
  expect(nano.target).not.toHaveBeenCalled();
  expect(nano.ask.mock.calls).toEqual([[Cmd.Stop]]);
});
