import { Frames } from "../protocol/cobs";
import { Cmd, frame, integer, status } from "../protocol/nano";
export type Log = (channel: string, b: Uint8Array) => void;
export type Request = (cmd: Cmd, arg?: number) => Promise<Uint8Array>;
const nano = (i: number) => "0e14000" + i + "-0af1-4582-a242-773e63054c68";
const probe = (i: number) => "0000010" + i + "-caab-3792-3d44-97ae51c1407a";
export function choose(isProbe: boolean, all: boolean) {
  if (!navigator.bluetooth)
    throw Error(
      "Use Chrome on Android over HTTPS or localhost with Bluetooth enabled.",
    );
  const service = isProbe ? probe(0) : nano(0);
  return navigator.bluetooth.requestDevice({
    ...(all
      ? { acceptAllDevices: true }
      : {
          filters: [
            isProbe
              ? { manufacturerData: [{ companyIdentifier: 0x09c7 }] }
              : { services: [service] },
          ],
        }),
    optionalServices: [service],
  });
}
async function service(device: BluetoothDevice, id: string) {
  const server = await device.gatt!.connect();
  return server.getPrimaryService(id);
}
function bytes(view: DataView) {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}
async function subscribe(
  c: BluetoothRemoteGATTCharacteristic,
  receive: (b: Uint8Array) => void,
) {
  c.addEventListener("characteristicvaluechanged", () =>
    receive(bytes(c.value!)),
  );
  await c.startNotifications();
}
export async function connectProbe(
  device: BluetoothDevice,
  receive: (b: Uint8Array) => void,
) {
  const s = await service(device, probe(0)).catch(() => {
    throw Error("Choose the thermometer itself, not the Booster or Display.");
  });
  const c = await s.getCharacteristic(probe(1));
  await subscribe(c, receive);
  if (c.properties.read) await c.readValue();
}
export async function connectNano(
  device: BluetoothDevice,
  log: Log,
  update: (s: ReturnType<typeof status>) => void,
): Promise<Request> {
  const s = await service(device, nano(0)),
    tx = await s.getCharacteristic(nano(1));
  const rx = new Frames(),
    events = new Frames();
  let pending: ((b: Uint8Array) => void) | undefined,
    abort: ((e: Error) => void) | undefined,
    closed = false;
  device.addEventListener(
    "gattserverdisconnected",
    () => {
      closed = true;
      abort?.(Error("Disconnected"));
    },
    { once: true },
  );
  await subscribe(await s.getCharacteristic(nano(2)), (b) => {
    log("RX", b);
    try {
      for (const msg of rx.push(b, true)) pending?.(msg);
    } catch {
      abort?.(Error("Malformed response"));
    }
  });
  await subscribe(await s.getCharacteristic(nano(3)), (b) => {
    log("ASYNC", b);
    try {
      for (const msg of events.push(b, true)) update(status(msg));
    } catch {
      events.data = [];
      log("Invalid ASYNC", b);
    }
  });
  let queue = Promise.resolve();
  return (cmd, arg) => {
    const result = queue.then(async () => {
      if (closed) throw Error("Connection lost");
      rx.data = [];
      const packet = frame(cmd, arg === undefined ? [] : integer(arg));
      let timer: number | undefined;
      try {
        const response = new Promise<Uint8Array>((resolve, reject) => {
          abort = reject;
          timer = window.setTimeout(() => reject(Error("Nano timeout")), 10000);
          pending = (b) =>
            b[0] === 0 && b[1] === cmd
              ? resolve(b.slice(2))
              : reject(Error("Command ID mismatch"));
        });
        const write = async () => {
          for (let i = 0; i < packet.length; i += 20) {
            const part = packet.slice(i, i + 20);
            log("TX", part);
            await tx.writeValueWithResponse(part);
          }
        };
        return (await Promise.all([response, write()]))[0];
      } catch (e) {
        closed = true;
        device.gatt?.disconnect();
        throw e;
      } finally {
        clearTimeout(timer);
        pending = abort = undefined;
      }
    });
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
