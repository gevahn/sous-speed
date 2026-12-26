import { afterEach, expect, it, vi } from "vitest";
import { Cmd, frame, integer } from "../protocol/nano";
import { connectNano, connectProbe } from "./link";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function setup(stuck = false) {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  const channel = () =>
    Object.assign(new EventTarget(), {
      startNotifications: async () => {},
      value: new DataView(new ArrayBuffer(0)),
    });
  const rx = channel(),
    alerts = channel();
  const sent: number[] = [];
  const tx = {
    writeValueWithResponse: async (bytes: Uint8Array) => {
      sent.push(bytes[2]);
      if (stuck) await new Promise(() => {});
    },
  };
  const service = {
    getCharacteristic: async (id: string) =>
      id.startsWith("0e140001") ? tx : id.startsWith("0e140002") ? rx : alerts,
  };
  const disconnect = vi.fn();
  const device = Object.assign(new EventTarget(), {
    gatt: {
      connect: async () => ({ getPrimaryService: async () => service }),
      disconnect,
    },
  });
  const log = vi.fn();
  const ask = await connectNano(
    device as unknown as BluetoothDevice,
    log,
    () => {},
  );
  function reply(cmd: Cmd, partial = false) {
    const data = frame(cmd, integer(1));
    rx.value = new DataView((partial ? data.slice(0, 2) : data).buffer);
    rx.dispatchEvent(new Event("characteristicvaluechanged"));
  }
  return { ask, sent, disconnect, reply, log, device, alerts };
}
it("detaches old Nano listeners and aborts pending work on disconnect", async () => {
  const { ask, device, alerts, reply, log, disconnect } = await setup();
  const pending = ask(Cmd.Units).catch(String);
  await vi.advanceTimersByTimeAsync(0);
  device.dispatchEvent(new Event("gattserverdisconnected"));
  expect(await pending).toContain("Disconnected");
  log.mockClear();
  reply(Cmd.Units);
  alerts.dispatchEvent(new Event("characteristicvaluechanged"));
  expect(log).not.toHaveBeenCalled();
  expect(disconnect).not.toHaveBeenCalled();
});
it.each([Cmd.Set, Cmd.Start, Cmd.Timer, Cmd.Minutes])(
  "Stop preempts a missing reply from command %i and discards queued writes",
  async (cmd) => {
    const { ask, sent, reply, disconnect } = await setup();
    const pending = ask(cmd).catch(String);
    await vi.advanceTimersByTimeAsync(20);
    const stale = ask(Cmd.Start).catch(String);
    const stop = ask(Cmd.Stop);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([cmd, Cmd.Stop]);
    await expect(ask(Cmd.Set, 600)).rejects.toThrow(/cancelled for Stop/);
    reply(cmd);
    reply(Cmd.Stop);
    await stop;
    expect(await pending).toContain("cancelled for Stop");
    expect(await stale).toContain("cancelled for Stop");
    expect(disconnect).not.toHaveBeenCalled();
    const fresh = ask(Cmd.Units);
    await vi.advanceTimersByTimeAsync(0);
    reply(Cmd.Units);
    await fresh;
  },
);
it("does not overlap Stop with an unacknowledged GATT write", async () => {
  const { ask, sent } = await setup(true);
  const pending = ask(Cmd.Start).catch(String);
  await vi.advanceTimersByTimeAsync(1);
  const stop = ask(Cmd.Stop).catch(String);
  await vi.advanceTimersByTimeAsync(10000);
  expect(sent).toEqual([Cmd.Start]);
  expect(await pending).toContain("timed out");
  expect(await stop).toContain("Connection lost");
});
it("keeps fresh probe events during a stalled read, then reconnects once on stale data", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  const channel = Object.assign(new EventTarget(), {
    value: new DataView(new ArrayBuffer(32)),
    properties: { read: true, notify: true },
    readValue: vi.fn(() => new Promise(() => {})),
  });
  const service = { getCharacteristic: async () => channel };
  const device = Object.assign(new EventTarget(), {
    gatt: {
      connect: async () => ({ getPrimaryService: async () => service }),
      disconnect: vi.fn(),
    },
  });
  const receive = vi.fn(),
    reconnect = vi.fn();
  const connected = connectProbe(
    device as unknown as BluetoothDevice,
    receive,
    undefined,
    reconnect,
  );
  await vi.advanceTimersByTimeAsync(1);
  const notify = () =>
    channel.dispatchEvent(new Event("characteristicvaluechanged"));
  notify();
  await connected;
  await vi.advanceTimersByTimeAsync(9000);
  channel.value.setUint8(4, 1);
  notify();
  await vi.advanceTimersByTimeAsync(10000);
  channel.value.setUint8(31, 1);
  channel.value.setUint8(27, 3);
  notify();
  expect(receive).toHaveBeenCalledTimes(2);
  expect(reconnect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5001);
  expect(reconnect).toHaveBeenCalledTimes(1);
  expect(device.gatt.disconnect).toHaveBeenCalledTimes(1);
  expect(channel.readValue).toHaveBeenCalledTimes(1);
  channel.value.setUint8(4, 2);
  notify();
  expect(receive).toHaveBeenCalledTimes(2);
});
it("retries an incomplete sensor response once, then ignores a late duplicate during the next command", async () => {
  const { ask, sent, reply, disconnect } = await setup();
  const sensor = ask(Cmd.Sensors);
  const units = ask(Cmd.Units);
  await vi.advanceTimersByTimeAsync(4000);
  reply(Cmd.Sensors, true);
  expect(sent).toEqual([Cmd.Sensors]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(sent).toEqual([Cmd.Sensors, Cmd.Sensors]);
  reply(Cmd.Sensors);
  await sensor;
  await vi.advanceTimersByTimeAsync(0);
  reply(Cmd.Sensors);
  reply(Cmd.Units);
  expect(await units).toEqual(Uint8Array.from(integer(1)));
  expect(disconnect).not.toHaveBeenCalled();
});
it.each([1000, 5500])(
  "Stop interrupts the pending sensor response at %i ms",
  async (delay) => {
    const { ask, sent, reply, disconnect } = await setup();
    const sensor = ask(Cmd.Sensors).catch(String);
    await vi.advanceTimersByTimeAsync(delay);
    const stop = ask(Cmd.Stop);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toBe(Cmd.Stop);
    reply(Cmd.Sensors);
    if (delay > 5000) reply(Cmd.Sensors);
    reply(Cmd.Stop);
    await stop;
    expect(await sensor).toContain("cancelled for Stop");
    await vi.advanceTimersByTimeAsync(10000);
    expect(sent.at(-1)).toBe(Cmd.Stop);
    expect(disconnect).not.toHaveBeenCalled();
  },
);
it.each([
  [Cmd.Sensors, false, 2],
  [Cmd.Target, false, 2],
  [Cmd.Units, false, 2],
  [Cmd.Minutes, false, 2],
  [Cmd.Sensors, true, 1],
  [Cmd.Start, false, 1],
  [Cmd.Set, false, 1],
  [Cmd.Timer, false, 1],
  [Cmd.Stop, false, 1],
] as const)(
  "keeps the ten second deadline for command %i with stalled write %s",
  async (cmd, stuck, count) => {
    const { ask, sent, disconnect } = await setup(stuck);
    const result = ask(cmd).catch(String);
    await vi.advanceTimersByTimeAsync(10000);
    expect(await result).toContain("timed out");
    expect(sent).toEqual(Array(count).fill(cmd));
    expect(disconnect).toHaveBeenCalledTimes(1);
  },
);
it.each([Cmd.Target, Cmd.Units])(
  "recovers a lost verification response for %i without replaying a set",
  async (cmd) => {
    const { ask, reply, sent, disconnect } = await setup();
    const write = ask(Cmd.Set, 1376);
    await vi.advanceTimersByTimeAsync(0);
    reply(Cmd.Set);
    await write;
    const verify = ask(cmd);
    await vi.advanceTimersByTimeAsync(5200);
    reply(cmd);
    await verify;
    expect(sent).toEqual([Cmd.Set, cmd, cmd]);
    expect(disconnect).not.toHaveBeenCalled();
  },
);
