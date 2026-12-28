import { BluetoothTimeout, timed } from "./timed";
export { BluetoothTimeout, timed };
import { Frames } from "../protocol/cobs";
import { Cmd, frame, integer, status } from "../protocol/nano";
import { predictionService } from "./prediction";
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
    optionalServices: isProbe ? [service, predictionService] : [service],
    ...(isProbe ? { optionalManufacturerData: [0x09c7] } : {}),
  });
}
type Progress = (stage: string) => void;
async function service(
  device: BluetoothDevice,
  id: string,
  progress: Progress,
  signal?: AbortSignal,
) {
  progress("Connecting");
  const server = await timed("Bluetooth connection", device.gatt!.connect());
  signal?.throwIfAborted();
  progress("Finding service");
  return timed(
    "Service discovery",
    server.getPrimaryService(id),
    id === probe(0) ? 5000 : undefined,
  );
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
  prepare?: (signal: AbortSignal) => (frame: Uint8Array) => Promise<void>,
  readDelay = () => 2000,
) {
  const session = new AbortController();
  const sync = prepare?.(session.signal);
  const abortOpening = () => session.abort();
  device.addEventListener("gattserverdisconnected", abortOpening);
  let c: BluetoothRemoteGATTCharacteristic;
  try {
    const s = await service(device, probe(0), progress, session.signal).catch(
      (e) => {
        if (e.name === "NotFoundError")
          throw Error(
            "Choose the thermometer itself, not the Booster or Display.",
          );
        throw e;
      },
    );
    session.signal.throwIfAborted();
    progress("Finding status");
    c = await timed("Probe status discovery", s.getCharacteristic(probe(1)));
    session.signal.throwIfAborted();
  } finally {
    device.removeEventListener("gattserverdisconnected", abortOpening);
  }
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
        readDelay() >= 60000 ? 25000 : 15000,
      );
      resolveFirst();
    }
    receive(b);
    if (b.length < 30) progress("Short probe status (" + b.length + " bytes)");
  };
  let notifyReady = false,
    syncing = false;
  const update = async (view: DataView) => {
    if (closed || !sync || syncing) return;
    syncing = true;
    try {
      await sync(bytes(view).slice());
    } finally {
      syncing = false;
    }
  };
  const changed = () => {
    if (!c.value || closed) return;
    deliver(c.value);
    if (notifyReady) void update(c.value).catch(restart);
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
    session.abort();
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
  // Android can report a transient read failure as NotSupportedError
  // even when the characteristic has already returned temperatures.
  function transientRead(e: unknown) {
    return (
      e instanceof DOMException &&
      (e.name === "NetworkError" ||
        (e.name === "NotSupportedError" &&
          /GATT Error Unknown/i.test(e.message)))
    );
  }
  // A rejected request is finished. A timeout may still have a live
  // operation, so never start an overlapping retry on that connection.
  async function readOnce() {
    try {
      return await readStatus();
    } catch (e) {
      if (closed || device.gatt?.connected !== true || !transientRead(e))
        throw e;
      progress("Read interrupted · retrying on this link");
      return readStatus();
    }
  }
  // A planned quiet interval is not a stalled stream. Keep the read timeout
  // and require a new sequence when the check-in actually runs.
  let sleeping = false;
  function schedule(started: number) {
    if (closed) return;
    const delay = readDelay();
    const remaining = delay - (Date.now() - started);
    if (delay >= 60000 && remaining > 0) {
      sleeping = true;
      clearTimeout(staleTimer);
      // Recheck preferences locally so leaving long cook restores live reads.
      timer = window.setTimeout(
        () => schedule(started),
        Math.min(4000, remaining),
      );
      return;
    }
    timer = window.setTimeout(poll, sleeping ? 0 : delay >= 60000 ? 0 : delay);
  }
  const poll = async () => {
    if (closed) return;
    try {
      const started = Date.now();
      const prior = previous;
      const check = sleeping;
      sleeping = false;
      const value = await timed("Probe status read", readOnce(), 8000);
      deliver(value);
      if (check && previous === prior)
        throw new BluetoothTimeout("Fresh probe status");
      await update(value);
      schedule(started);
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
      const read = readOnce().then(
        (view) => {
          deliver(view);
          return view;
        },
        (e) => {
          if (transientRead(e)) throw e;
          if (!closed) progress("Read failed (" + String(e) + ")");
        },
      );
      await timed("Probe status read", Promise.race([read, first]), timeout);
      if (closed) return;
      if (previous) {
        progress("Reading status every " + readDelay() / 1000 + " seconds");
        // An event can arrive while the GATT read remains pending. Keep
        // receiving fresh events, without queuing a second operation.
        void read
          .then(async (view) => {
            if (view) await update(view);
            schedule(Date.now());
          })
          .catch(restart);
        return;
      }
    }
    if (!c.properties.notify && !c.properties.indicate)
      throw Error("No readable probe status or notifications");
    progress("Enabling probe notifications");
    const subscription = c.startNotifications();
    await timed("Enable notifications", Promise.race([first, subscription]));
    // If an event wins the race, wait for the subscription operation to
    // finish before allowing the UART service to use GATT.
    void subscription.then(() => {
      if (!closed) notifyReady = true;
    }, restart);
    if (!previous && !closed) {
      progress("Waiting for first probe notification");
      await timed("First probe status", first, 15000);
    }
    if (!closed) {
      progress("Receiving probe notifications");
    }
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
