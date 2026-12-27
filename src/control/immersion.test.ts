import { test, expect } from "vitest";
import { ImmersionWatch } from "./immersion";
function fixture() {
  const watch = new ImmersionWatch();
  let time = 0;
  function run(seconds: number, shaft = 68, handle = 68, bath = 68, core = 68) {
    const events = [];
    for (let s = 0; s < seconds; s += 5) {
      const e = watch.observe(time, bath, core, [
        core,
        core,
        core,
        core,
        core,
        core,
        shaft,
        handle,
      ]);
      if (e) events.push(e.alarm);
      time += 5000;
    }
    return events;
  }
  return { run, watch };
}
test("ignore warmup, short dips and a rising bath, warn once and rearm after recovery", () => {
  const { run } = fixture();
  expect(run(180, 63, 60)).toEqual([]);
  run(130);
  expect(run(60, 68, 68, 70)).toEqual([]);
  expect(run(25, 65, 65)).toEqual([]);
  run(5);
  expect(run(90, 66, 66)).toEqual([true]);
  expect(run(70)).toEqual([false]);
  expect(run(40, 68, 64)).toEqual([true]);
});
test("normal sensor offset and interrupted exposure cannot trigger the warning", () => {
  const { run, watch } = fixture();
  run(130, 67, 67);
  expect(run(60, 66, 66)).toEqual([]);
  expect(run(25, 64, 64)).toEqual([]);
  watch.interrupt();
  expect(run(25, 64, 64)).toEqual([]);
  expect(run(30, 64, 64)).toEqual([true]);
});
