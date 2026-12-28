import { timed } from "./timed";
import { temperatures } from "../protocol/probe";

const uart = (n: number) => "6e40000" + n + "-b5a3-f393-e0a9-e50e24dcca9e";
export const predictionService = uart(1);
function crc(bytes: Uint8Array) {
  let v = 65535;
  for (const b of bytes) {
    v ^= b << 8;
    for (let i = 0; i < 8; i++)
      v = ((v << 1) ^ (v & 32768 ? 0x1021 : 0)) & 65535;
  }
  return v;
}
export function command(code: 4 | 5 | 9, payload: number[]) {
  const body = new Uint8Array([code, payload.length, ...payload]);
  const sum = crc(body);
  return new Uint8Array([202, 254, sum & 255, sum >> 8, ...body]);
}
// Chrome can deliver a fraction of a response, or several records together.
export class Responses {
  private rest = new Uint8Array();
  push(
    part: DataView,
    receive: (cmd: number, ok: boolean, payload: Uint8Array) => void,
  ) {
    const data = new Uint8Array(this.rest.length + part.byteLength);
    data.set(this.rest);
    data.set(
      new Uint8Array(part.buffer, part.byteOffset, part.byteLength),
      this.rest.length,
    );
    let pos = 0;
    while (pos + 7 <= data.length) {
      if (data[pos] !== 202 || data[pos + 1] !== 254) {
        pos++;
        continue;
      }
      const end = pos + 7 + data[pos + 6];
      if (end > data.length) break;
      const body = data.subarray(pos + 4, end);
      if (crc(body) !== (data[pos + 2] | (data[pos + 3] << 8))) {
        pos++;
        continue;
      }
      receive(body[0], body[1] === 1, body.subarray(3));
      pos = end;
    }
    this.rest = data.slice(pos);
  }
}
export type LogSample = { seq: number; t: number[] };
export class ProbeUart {
  private rx?: BluetoothRemoteGATTCharacteristic;
  private receive?: (cmd: number, ok: boolean, payload: Uint8Array) => void;
  constructor(
    private device: BluetoothDevice,
    protected signal: AbortSignal,
  ) {}
  protected async prepare() {
    if (this.rx) return this.rx;
    this.signal.throwIfAborted();
    const svc = await timed(
      "Probe UART service",
      this.device.gatt!.getPrimaryService(predictionService),
      3000,
    );
    this.signal.throwIfAborted();
    const rx = await timed(
      "Probe UART command",
      svc.getCharacteristic(uart(2)),
      3000,
    );
    this.signal.throwIfAborted();
    const tx = await timed(
      "Probe UART response",
      svc.getCharacteristic(uart(3)),
      3000,
    );
    this.signal.throwIfAborted();
    const parser = new Responses();
    tx.addEventListener(
      "characteristicvaluechanged",
      () => {
        if (tx.value)
          parser.push(tx.value, (...args) => this.receive?.(...args));
      },
      { signal: this.signal },
    );
    await timed("Probe UART notifications", tx.startNotifications(), 3500);
    this.signal.throwIfAborted();
    return (this.rx = rx);
  }
  protected async exchange(
    rx: BluetoothRemoteGATTCharacteristic,
    data: Uint8Array,
    accept: (payload: Uint8Array) => boolean,
    timeout = 2000,
  ) {
    if (this.receive) throw Error("Probe command already pending");
    this.signal.throwIfAborted();
    let finish!: (ok: boolean) => void;
    const reply = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    this.receive = (cmd, ok, payload) => {
      if (cmd === data[4] && (!ok || accept(payload))) finish(ok);
    };
    try {
      const packet = new Uint8Array(data);
      await timed(
        "Probe UART write",
        rx.properties.write
          ? rx.writeValueWithResponse(packet)
          : rx.writeValueWithoutResponse(packet),
        3000,
      );
      this.signal.throwIfAborted();
      return await timed("Probe UART response", reply, timeout).catch(
        () => false,
      );
    } finally {
      this.receive = undefined;
    }
  }
  async setPower(alwaysOn: boolean, beforeWrite: () => boolean) {
    const rx = await this.prepare();
    this.signal.throwIfAborted();
    if (!beforeWrite()) return false;
    return this.exchange(
      rx,
      command(9, [Number(alwaysOn)]),
      (b) => b.length === 0,
    );
  }
  async readLogs(start: number, end: number) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end > 0xffffffff ||
      end < start ||
      end - start >= 60
    )
      throw Error("Invalid probe log range");
    const rx = await this.prepare();
    const range = new DataView(new ArrayBuffer(8));
    range.setUint32(0, start, true);
    range.setUint32(4, end, true);
    const samples = new Map<number, LogSample>();
    const ok = await this.exchange(
      rx,
      command(4, [...new Uint8Array(range.buffer)]),
      (b) => {
        if (b.length !== 24) return false;
        const seq = new DataView(
          b.buffer,
          b.byteOffset,
          b.byteLength,
        ).getUint32(0, true);
        if (seq < start || seq > end) return false;
        samples.set(seq, { seq, t: temperatures(b.subarray(4, 17)) });
        return samples.size === end - start + 1;
      },
      Math.max(2000, (end - start + 1) * 125),
    );
    this.signal.throwIfAborted();
    if (!ok) throw Error("Incomplete probe history");
    return [...samples.values()].sort((a, b) => a.seq - b.seq);
  }
}
