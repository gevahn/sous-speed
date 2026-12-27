import { it, expect, vi } from "vitest";
import { ProbePower, type PowerState } from "./probePower";
import { command } from "./probeUart";
import { sameProbeSample } from "../protocol/probe";

function frame(mode: number) {
  const b = new Uint8Array(100);
  b[49] = mode | 4;
  return b;
}
function setup(state: PowerState = "none") {
  const note = vi.fn(),
    save = vi.fn(() => true);
  const mode = new ProbePower("test", state, save, note);
  const signal = new AbortController();
  const setPower = vi.fn(async (_on: boolean, before: () => boolean) =>
    before(),
  );
  const status = (n: number) =>
    mode.status(frame(n), { setPower }, signal.signal);
  return { mode, save, note, signal, setPower, status };
}
it("uses a single byte power request and verifies independently of acknowledgement", async () => {
  expect([...command(9, [1])]).toEqual([202, 254, 29, 113, 9, 1, 1]);
  expect([...command(9, [0])]).toEqual([202, 254, 60, 97, 9, 1, 0]);
  const { mode, status, setPower, note, save } = setup();
  await status(0);
  expect(save).toHaveBeenCalledWith("owned");
  expect(note.mock.calls.at(-1)?.[1]).toBe(false);
  await status(0);
  expect(setPower).toHaveBeenCalledTimes(1);
  await status(1);
  expect(note).toHaveBeenLastCalledWith("Probe · Always On verified", true);
  expect(sameProbeSample(frame(0), frame(1))).toBe(true);
  mode.restore();
  expect(save).toHaveBeenLastCalledWith("restore");
  await status(1);
  expect(setPower).toHaveBeenLastCalledWith(false, expect.any(Function));
  await status(0);
  expect(save).toHaveBeenLastCalledWith("none");
  expect(note).toHaveBeenLastCalledWith(
    "Probe · Standby in Charger verified",
    true,
  );
});
it("accepts a verified mode change after an acknowledgement is lost", async () => {
  const { status, setPower, note } = setup();
  setPower.mockImplementation(async (_, before) => {
    before();
    return false;
  });
  await status(0);
  expect(note.mock.calls.at(-1)?.[1]).toBe(false);
  await status(1);
  expect(note).toHaveBeenLastCalledWith("Probe · Always On verified", true);
  expect(setPower).toHaveBeenCalledTimes(1);
});
it("preserves a pre-existing Always On unless the user explicitly selects standby", async () => {
  const { mode, status, setPower } = setup();
  await status(1);
  mode.restore();
  await status(1);
  expect(setPower).not.toHaveBeenCalled();
  mode.toggle();
  await status(1);
  expect(setPower).toHaveBeenCalledWith(false, expect.any(Function));
});
it("resumes restoration on reconnect, leaving reserved and short statuses alone", async () => {
  const { mode, status, setPower, signal } = setup("restore");
  await mode.status(frame(0).slice(0, 49), { setPower }, signal.signal);
  await status(2);
  await status(3);
  expect(setPower).not.toHaveBeenCalled();
  await status(1);
  expect(setPower).toHaveBeenCalledWith(false, expect.any(Function));
});
it("never loops on failed verification and allows an explicit retry", async () => {
  const { mode, status, setPower } = setup();
  await status(0);
  mode.disconnect();
  mode.reconnect();
  for (let i = 0; i < 6; i++) await status(0);
  expect(setPower).toHaveBeenCalledTimes(1);
  expect(mode.action).toBe("Retry Always On");
  mode.toggle();
  await status(0);
  expect(setPower).toHaveBeenCalledTimes(2);
});
it("cancels a queued change on disconnect, storage failure or stop", async () => {
  for (const cancel of ["disconnect", "storage", "stop"]) {
    const { mode, save, setPower, status } = setup();
    setPower.mockImplementation(async (_, before) => {
      if (cancel === "stop") mode.restore();
      if (cancel === "disconnect") mode.disconnect();
      if (cancel === "storage") save.mockReturnValue(false);
      return before();
    });
    await status(0);
    expect(await setPower.mock.results[0].value).toBe(false);
  }
});
