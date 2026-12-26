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
type Progress = (stage: string) => void;
export async function timed<T>(
  name: string,
  operation: Promise<T>,
  ms = 12000,
): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(Error(name + " timed out")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function service(
  device: BluetoothDevice,
  id: string,
  progress: Progress,
) {
  progress("Connecting");
  const server = await timed("Bluetooth connection", device.gatt!.connect());
  progress("Finding service");
  return timed("Service discovery", server.getPrimaryService(id));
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
  await timed("Enable notifications", c.startNotifications());
}
export async function connectProbe(
  device: BluetoothDevice,
  receive: (b: Uint8Array) => void,
  progress: Progress = () => {},
) {
  const s = await service(device, probe(0), progress).catch((e) => {
    if (e.name === "NotFoundError")
      throw Error("Choose the thermometer itself, not the Booster or Display.");
    throw e;
  });
  progress("Finding status");
  const c = await timed(
    "Probe status discovery",
    s.getCharacteristic(probe(1)),
  );
  let got = false;
  let resolveFirst!: () => void;
  const first = new Promise<void>((resolve) => {
    resolveFirst = resolve;
  });
  const deliver = (b: Uint8Array) => {
    receive(b);
    if (!got && b.length >= 30) {
      got = true;
      resolveFirst();
    }
  };
  progress("Subscribing");
  await subscribe(c, deliver);
  if (!got) {
    progress("Waiting for data");
    // A successful GATT read may also dispatch a notification. Consume it once.
    if (c.properties.read)
      void c
        .readValue()
        .then((v) => {
          if (!got) deliver(bytes(v));
        })
        .catch((e) => {
          if (!got) progress("Waiting for notification (" + String(e) + ")");
        });
    await timed("First probe status", first, 15000);
  }
}
export async function connectNano(
  device: BluetoothDevice,
  log: Log,
  update: (s: ReturnType<typeof status>) => void,
  progress: Progress = () => {},
): Promise<Request> {
  const s = await service(device, nano(0), progress);
  progress("Finding channels");
  const channel = (i: number) =>
    timed("Nano channel " + i, s.getCharacteristic(nano(i)));
  const tx = await channel(1);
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
  progress("Subscribing RX");
  await subscribe(await channel(2), (b) => {
    log("RX", b);
    try {
      for (const msg of rx.push(b, true)) pending?.(msg);
    } catch {
      abort?.(Error("Malformed response"));
    }
  });
  progress("Subscribing ASYNC");
  await subscribe(await channel(3), (b) => {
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

      try {
        const response = new Promise<Uint8Array>((resolve, reject) => {
          abort = reject;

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
        return (
          await timed(
            "Nano " + Cmd[cmd],
            Promise.all([response, write()]),
            10000,
          )
        )[0];
      } catch (e) {
        closed = true;
        log("Nano " + Cmd[cmd] + " failed: " + String(e), new Uint8Array());
        device.gatt?.disconnect();
        throw e;
      } finally {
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
