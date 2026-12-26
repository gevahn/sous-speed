import { Frames } from "../protocol/cobs";
import { Cmd, frame, integer, status } from "../protocol/nano";
import { sameProbeSample } from "../protocol/probe";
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
    ...(isProbe ? { optionalManufacturerData: [0x09c7] } : {}),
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
  signal: AbortSignal,
  receive: (b: Uint8Array) => void,
) {
  signal.throwIfAborted();
  c.addEventListener(
    "characteristicvaluechanged",
    () => {
      if (c.value) receive(bytes(c.value));
    },
    { signal },
  );
  await timed("Enable notifications", c.startNotifications());
  signal.throwIfAborted();
}
export type ProbeAttempt = "direct" | "retry" | "notify";
export async function connectProbe(
  device: BluetoothDevice,
  receive: (b: Uint8Array) => void,
  progress: Progress = () => {},
  reconnect: () => void = () => {},
  attempt: ProbeAttempt = "direct",
  observeRead?: (
    started: number,
    result: Uint8Array | "timeout" | "failed" | "interrupted",
  ) => void,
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
  let staleTimer = 0;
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
    if (sameProbeSample(previous, b)) return;
    if (b.length >= 30) {
      previous = b.slice();
      clearTimeout(staleTimer);
      staleTimer = window.setTimeout(
        () => restart(new BluetoothTimeout("Fresh probe status")),
        15000,
      );
      resolveFirst();
    }
    receive(b);
    if (b.length < 30) progress("Short probe status (" + b.length + " bytes)");
  };
  const changed = () => {
    if (c.value) deliver(c.value);
  };
  let pending: number | undefined;
  const record = (
    result: Uint8Array | "timeout" | "failed" | "interrupted",
  ) => {
    if (pending === undefined) return;
    const started = pending;
    pending = undefined;
    observeRead?.(started, result);
  };
  const readStatus = () => {
    pending = performance.now();
    return c.readValue().then(
      (view) => {
        record(bytes(view));
        return view;
      },
      (err) => {
        record("failed");
        throw err;
      },
    );
  };
  const stop = () => {
    record("interrupted");
    closed = true;
    clearTimeout(timer);
    clearTimeout(staleTimer);
    c.removeEventListener("characteristicvaluechanged", changed);
    device.removeEventListener("gattserverdisconnected", stop);
  };
  device.addEventListener("gattserverdisconnected", stop);
  c.addEventListener("characteristicvaluechanged", changed);
  const restart = (e: unknown) => {
    if (closed) return;
    if (e instanceof BluetoothTimeout) record("timeout");
    progress(String(e));
    stop();
    device.gatt?.disconnect();
    reconnect();
  };
  const poll = async () => {
    if (closed) return;
    try {
      deliver(await timed("Probe status read", readStatus(), 8000));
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
      const read = readStatus().then(deliver, (e) => {
        if (!closed) progress("Read failed (" + String(e) + ")");
      });
      await timed("Probe status read", Promise.race([read, first]), timeout);
      if (closed) return;
      if (previous) {
        progress("Reading status every 2 seconds");
        // An event can arrive while the GATT read remains pending. Keep
        // receiving fresh events, without queuing a second operation.
        void read.then(() => {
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
    if (e instanceof BluetoothTimeout) record("timeout");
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
  const listeners = new AbortController();
  const close = () => {
    closed = true;
    listeners.abort();
    abort?.(Error("Disconnected"));
  };
  device.addEventListener("gattserverdisconnected", close, {
    signal: listeners.signal,
  });
  try {
    progress("Subscribing RX");
    await subscribe(await channel(2), listeners.signal, (b) => {
      log("RX", b);
      try {
        for (const msg of rx.push(b, true)) pending?.(msg);
      } catch {
        abort?.(Error("Malformed response"));
      }
    });
    progress("Subscribing ASYNC");
    await subscribe(await channel(3), listeners.signal, (b) => {
      log("ASYNC", b);
      try {
        for (const msg of events.push(b, true)) update(status(msg));
      } catch {
        events.data = [];
        log("Invalid ASYNC", b);
      }
    });
  } catch (e) {
    close();
    throw e;
  }
  let queue = Promise.resolve();
  let interruptResponse: (() => void) | undefined;
  let stopsQueued = 0;
  const readOnly = (cmd: Cmd) =>
    [Cmd.Sensors, Cmd.Units, Cmd.Target, Cmd.Minutes].includes(cmd);
  const possibleDuplicates = new Set<number>();
  const interrupted = new SensorReadCancelled(
    "Nano command cancelled for Stop",
  );
  return (cmd, arg) => {
    if (cmd === Cmd.Stop) {
      stopsQueued++;
      interruptResponse?.();
    } else if (stopsQueued) return Promise.reject(interrupted);
    const result = queue.then(async () => {
      if (closed) throw Error("Connection lost");
      if (cmd !== Cmd.Stop && stopsQueued) throw interrupted;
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
          // A pending GATT write must finish, but Stop need not wait for
          // the Nano's application-level reply, even to Start or Set.
          if (cmd === Cmd.Stop || closed) return;
          interruptResponse = () => abort?.(interrupted);
          if (stopsQueued) return interruptResponse();
          if (!readOnly(cmd)) return;
          // Only retry an acknowledged request with a missing response.
          // Never overlap Bluetooth writes or extend the original deadline.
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
          interruptResponse = undefined;
          await write();
          interruptResponse = () => abort?.(interrupted);
          if (stopsQueued) interruptResponse();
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
        log(
          name +
            " failed: " +
            String(e) +
            " · " +
            (awaitingWrite ? "Bluetooth write pending" : "waiting for reply") +
            (retry ? " after retry" : ""),
          new Uint8Array(),
        );
        if (!closed) {
          close();
          device.gatt?.disconnect();
        }
        throw e;
      } finally {
        clearTimeout(retryTimer);
        interruptResponse = undefined;
        pending = abort = undefined;
      }
    });
    const done = () => {
      if (cmd === Cmd.Stop) stopsQueued--;
    };
    queue = result.then(done, done);
    return result;
  };
}
