import { Frames } from "../protocol/cobs";
import { Cmd, frame, integer, status } from "../protocol/nano";
export class SensorReadCancelled extends Error {}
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
export class BluetoothTimeout extends Error {
  constructor(readonly stage: string) {
    super(stage + " timed out");
  }
}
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
        timer = window.setTimeout(() => reject(new BluetoothTimeout(name)), ms);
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
export type ProbeAttempt = "direct" | "retry" | "notify";
export async function connectProbe(
  device: BluetoothDevice,
  receive: (b: Uint8Array) => void,
  progress: Progress = () => {},
  reconnect: () => void = () => {},
  attempt: ProbeAttempt = "direct",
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
  progress(
    `Status flags · read ${!!c.properties.read}, notify ${!!c.properties.notify}, indicate ${!!c.properties.indicate}`,
  );
  let closed = false;
  let timer = 0;
  let previous: Uint8Array | undefined;
  let resolveFirst!: () => void;
  const first = new Promise<void>((resolve) => {
    resolveFirst = resolve;
  });
  const deliver = (view: DataView) => {
    if (closed) return;
    const b = bytes(view);
    // Reads can also fire characteristicvaluechanged. A repeated status
    // (including the log sequence) must not refresh the control watchdog.
    if (
      previous &&
      previous.length === b.length &&
      previous.every((v, i) => v === b[i])
    )
      return;
    if (b.length >= 30) {
      previous = b.slice();
      resolveFirst();
    }
    receive(b);
    if (b.length < 30) progress("Short probe status (" + b.length + " bytes)");
  };
  const changed = () => {
    if (c.value) deliver(c.value);
  };
  const stop = () => {
    closed = true;
    clearTimeout(timer);
    c.removeEventListener("characteristicvaluechanged", changed);
    device.removeEventListener("gattserverdisconnected", stop);
  };
  device.addEventListener("gattserverdisconnected", stop);
  c.addEventListener("characteristicvaluechanged", changed);
  const restart = (e: unknown) => {
    if (closed) return;
    progress(String(e));
    stop();
    device.gatt?.disconnect();
    reconnect();
  };
  const poll = async () => {
    if (closed) return;
    try {
      deliver(await timed("Probe status read", c.readValue(), 8000));
      if (!closed) timer = window.setTimeout(poll, 2000);
    } catch (e) {
      restart(e);
    }
  };
  try {
    // Avoid the Android subscription stall by reading status directly.
    if (c.properties.read && attempt !== "notify") {
      const timeout = attempt === "retry" ? 15000 : 8000;
      progress(
        attempt === "retry"
          ? "Retrying direct read · up to 15 s"
          : "Reading status",
      );
      const read = c.readValue().then(deliver, (e) => {
        if (!closed) progress("Read failed (" + String(e) + ")");
      });
      await timed("Probe status read", Promise.race([read, first]), timeout);
      if (closed) return;
      if (previous) {
        progress("Reading status every 2 seconds");
        // Never queue another operation behind a pending Bluetooth read.
        void timed("Probe status read", read, 8000).then(() => {
          if (!closed) timer = window.setTimeout(poll, 2000);
        }, restart);
        return;
      }
    }
    if (!c.properties.notify && !c.properties.indicate)
      throw Error("No readable probe status or notifications");
    progress("Enabling probe notifications");
    await timed(
      "Enable notifications",
      Promise.race([first, c.startNotifications()]),
    );
    if (!previous && !closed) {
      progress("Waiting for first probe notification");
      await timed("First probe status", first, 15000);
    }
    if (!closed) progress("Receiving probe notifications");
  } catch (e) {
    stop();
    throw e;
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
  let interruptRead: (() => void) | undefined;
  let stopsQueued = 0;
  const readOnly = (cmd: Cmd) =>
    [Cmd.Sensors, Cmd.Units, Cmd.Target].includes(cmd);
  const possibleDuplicates = new Set<number>();
  const interrupted = new SensorReadCancelled("Nano read cancelled for Stop");
  return (cmd, arg) => {
    if (cmd === Cmd.Stop) {
      stopsQueued++;
      interruptRead?.();
    }
    const result = queue.then(async () => {
      if (cmd === Cmd.Stop) stopsQueued--;
      if (closed) throw Error("Connection lost");
      if (readOnly(cmd) && stopsQueued) throw interrupted;
      let awaitingWrite = false;
      const name = "Nano " + Cmd[cmd];
      let retryTimer: number | undefined;
      let retry = false;
      rx.data = [];
      const packet = frame(cmd, arg === undefined ? [] : integer(arg));

      try {
        const response = new Promise<Uint8Array>((resolve, reject) => {
          abort = reject;

          pending = (b) => {
            // Replies carry a command ID, but no request ID.
            if (
              cmd !== b[1] &&
              b[0] === 0 &&
              (possibleDuplicates.delete(b[1]) ||
                (cmd === Cmd.Stop && readOnly(b[1])))
            ) {
              log("Nano " + Cmd[b[1]] + " late reply ignored", b);
              return;
            }
            if (b[0] === 0 && b[1] === cmd) resolve(b.slice(2));
            else reject(Error("Command ID mismatch"));
          };
        });
        const write = async () => {
          if (cmd === Cmd.Stop || cmd === Cmd.Start || cmd === Cmd.Timer)
            log(
              "App sending " +
                Cmd[cmd] +
                (cmd === Cmd.Timer ? " " + arg + " min" : ""),
              new Uint8Array(),
            );
          awaitingWrite = true;
          for (let i = 0; i < packet.length; i += 20) {
            const part = packet.slice(i, i + 20);
            log("TX", part);
            await tx.writeValueWithResponse(part);
          }
          awaitingWrite = false;
        };
        const send = async () => {
          await write();
          if (!readOnly(cmd) || closed) return;
          // Only retry an acknowledged request with a missing response.
          // Never overlap Bluetooth writes or extend the original deadline.
          interruptRead = () => abort?.(interrupted);
          if (stopsQueued) return interruptRead();
          const missing = await Promise.race([
            response.then(() => false),
            new Promise<boolean>((resolve) => {
              retryTimer = window.setTimeout(() => resolve(true), 5000);
            }),
          ]);
          if (!missing || closed || stopsQueued) return;
          retry = true;
          possibleDuplicates.add(cmd);
          rx.data = [];
          log(name + " retry 1/1 · no complete reply", new Uint8Array());
          interruptRead = undefined;
          await write();
          interruptRead = () => abort?.(interrupted);
          if (stopsQueued) interruptRead();
        };
        const [reply] = await timed(
          "Nano " + Cmd[cmd],
          Promise.all([response, send()]),
          10000,
        );
        if (retry) log(name + " recovered after retry", new Uint8Array());
        return reply;
      } catch (e) {
        if (e === interrupted) {
          possibleDuplicates.add(cmd);
          throw e;
        }
        closed = true;
        log(
          name +
            " failed: " +
            String(e) +
            " · " +
            (awaitingWrite ? "Bluetooth write pending" : "waiting for reply") +
            (retry ? " after retry" : ""),
          new Uint8Array(),
        );
        device.gatt?.disconnect();
        throw e;
      } finally {
        clearTimeout(retryTimer);
        interruptRead = undefined;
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
