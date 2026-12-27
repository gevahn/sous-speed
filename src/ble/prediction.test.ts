import { it, expect, vi, afterEach } from "vitest";
import { Prediction, predictionPacket } from "./prediction";
afterEach(() => vi.unstubAllGlobals());
function status(raw = 0, mode = raw ? 1 : 0) {
  const b = new Uint8Array(30);
  b[23] = (mode << 4) | 1;
  b[24] = raw & 255;
  b[25] = raw >> 8;
  return b;
}
function setup() {
  vi.stubGlobal("window", globalThis);
  const signal = new AbortController();
  const tx = Object.assign(new EventTarget(), {
    value: new DataView(Uint8Array.of(202, 254, 93, 20, 5, 1, 0).buffer),
    startNotifications: vi.fn(async () => {}),
  });
  const write = vi.fn(async (_b: Uint8Array) => {
    tx.dispatchEvent(new Event("characteristicvaluechanged"));
  });
  const rx = { properties: { write: true }, writeValueWithResponse: write };
  const service = vi.fn(async () => ({
    getCharacteristic: async (id: string) =>
      id.startsWith("6e400002") ? rx : tx,
  }));
  const d = {
    gatt: { getPrimaryService: service },
  } as unknown as BluetoothDevice;
  const state = { want: undefined as number | undefined, owned: 0 };
  const note = vi.fn();
  const create = () =>
    new Prediction(
      d,
      signal.signal,
      () => state.want,
      () => state.owned,
      (v) => {
        state.owned = v;
        return true;
      },
      note,
    );
  return { manager: create(), create, state, tx, signal, write, note, service };
}
it("matches the probe's set and clear command bytes", () => {
  expect([...predictionPacket(544)]).toEqual([202, 254, 197, 48, 5, 2, 32, 6]);
  expect([...predictionPacket(0)]).toEqual([202, 254, 229, 86, 5, 2, 0, 0]);
  expect(() => predictionPacket(1024)).toThrow();
});
it("leaves pairing read-only, verifies set, reuses on reconnect and restores only its own prediction", async () => {
  const { manager, state, write, service, create, note } = setup();
  await manager.status(status());
  expect(service).not.toHaveBeenCalled();
  state.want = 544;
  await manager.status(status());
  expect(write).toHaveBeenCalledWith(predictionPacket(544));
  expect(note).toHaveBeenLastCalledWith("Probe acknowledged · checking status");
  await manager.status(status(544));
  expect(note.mock.calls.at(-1)?.[0]).toContain("verified");
  const next = create();
  await next.status(status(544));
  expect(write).toHaveBeenCalledTimes(1);
  state.want = 0;
  await next.status(status(544));
  expect(write).toHaveBeenLastCalledWith(predictionPacket(0));
  expect(state.owned).toBe(544);
  await next.status(status());
  expect(state.owned).toBe(0);
});
it("preserves an existing or externally changed prediction", async () => {
  const { manager, state, service } = setup();
  state.want = 544;
  await manager.status(status(650, 2));
  state.want = 0;
  state.owned = 544;
  await manager.status(status(600));
  expect(state.owned).toBe(0);
  expect(service).not.toHaveBeenCalled();
});
it("never writes after disconnect or cancelled preparation", async () => {
  for (const disconnect of [false, true]) {
    const { manager, state, write, signal, tx } = setup();
    state.want = 544;
    tx.startNotifications.mockImplementation(async () => {
      if (disconnect) signal.abort();
      else state.want = 0;
    });
    await manager.status(status());
    expect(write).not.toHaveBeenCalled();
  }
});
it("does not keep writing when a probe acknowledges but never reflects the target", async () => {
  const { manager, state, write, note } = setup();
  state.want = 544;
  for (let i = 0; i < 4; i++) await manager.status(status());
  expect(write).toHaveBeenCalledTimes(1);
  expect(note.mock.calls.at(-1)?.[1]).toBe("blocked");
});
