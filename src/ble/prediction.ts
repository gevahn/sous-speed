import { probe } from "../protocol/probe";
import { timed, BluetoothTimeout } from "./timed";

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
export function predictionPacket(raw: number) {
  if (!Number.isInteger(raw) || raw < 0 || raw > 1023)
    throw Error("Invalid probe setpoint");
  const word = raw ? raw | 1024 : 0;
  const data = new Uint8Array([5, 2, word & 255, word >> 8]);
  const sum = crc(data);
  return new Uint8Array([202, 254, sum & 255, sum >> 8, ...data]);
}

// One session per GATT connection. Called only between status operations.
export class Prediction {
  private rx?: BluetoothRemoteGATTCharacteristic;
  private ack?: (ok: boolean) => void;
  private sent?: number;
  private checks = 0;
  private keepExisting = false;
  constructor(
    private device: BluetoothDevice,
    private signal: AbortSignal,
    private desired: () => number | undefined,
    private owned: () => number,
    private save: (raw: number) => boolean,
    private note: (msg: string, state?: "blocked" | "done") => void,
  ) {}

  private async prepare() {
    if (this.rx) return this.rx;
    const svc = await timed(
      "Prediction service",
      this.device.gatt!.getPrimaryService(predictionService),
      3000,
    );
    this.signal.throwIfAborted();
    const rx = await timed(
      "Prediction command",
      svc.getCharacteristic(uart(2)),
      3000,
    );
    this.signal.throwIfAborted();
    const tx = await timed(
      "Prediction response",
      svc.getCharacteristic(uart(3)),
      3000,
    );
    this.signal.throwIfAborted();
    tx.addEventListener(
      "characteristicvaluechanged",
      () => {
        const v = tx.value;
        if (
          !v ||
          v.byteLength !== 7 ||
          v.getUint16(0) !== 0xcafe ||
          v.getUint8(4) !== 5 ||
          v.getUint8(6) !== 0
        )
          return;
        if (
          crc(new Uint8Array(v.buffer, v.byteOffset + 4, 3)) ===
          v.getUint16(2, true)
        )
          this.ack?.(v.getUint8(5) === 1);
      },
      { signal: this.signal },
    );
    await timed("Prediction notifications", tx.startNotifications(), 3500);
    this.signal.throwIfAborted();
    return (this.rx = rx);
  }
  async status(frame: Uint8Array) {
    if (this.signal.aborted || frame.length < 30) return;
    const p = probe(frame),
      mode = p.predictionMode,
      current = Math.round(p.predictionSetpoint * 10);
    const want = this.desired(),
      own = this.owned();
    if (p.mode > 1) return;
    if (this.sent !== undefined) {
      const match = mode === (this.sent ? 1 : 0) && current === this.sent;
      if (match) {
        if (!current) this.save(0);
        this.note(
          current
            ? p.mode
              ? "Prediction set · waiting for eight sensors"
              : "Prediction verified · eight sensors"
            : "Probe prediction restored",
          current ? undefined : "done",
        );
        this.sent = undefined;
      } else if (++this.checks < 3) return;
      else {
        this.sent = undefined;
        this.note(
          "Prediction change unconfirmed. Check the probe in the Combustion app.",
          "blocked",
        );
        return;
      }
    }
    if (want === undefined) return;
    // Never replace an existing prediction or clear another controller's target.
    if (mode || current) {
      if (!own || mode !== 1 || own !== current) {
        if (own) this.save(0);
        this.keepExisting = true;
        this.note("Keeping existing probe prediction", "done");
        return;
      }
      if (want === current) {
        if (!p.mode) this.note("Prediction verified · eight sensors");
        return;
      }
    } else {
      if (!want) {
        if (own && !p.mode) this.save(0);
        if (!p.mode) this.note("Probe prediction off", "done");
        return;
      }
    }
    if (this.keepExisting) return;
    if (!Number.isInteger(want) || want < 0 || want > 1023) return;
    try {
      const rx = await this.prepare();
      this.signal.throwIfAborted();
      if (this.desired() !== want) return;
      if (want && !this.save(want)) throw Error("Cannot save probe setting");
      const reply = new Promise<boolean>((resolve) => {
        this.ack = resolve;
      });
      this.sent = want;
      this.checks = 0;
      this.note(
        want ? "Setting probe prediction" : "Restoring probe prediction",
      );
      const data = predictionPacket(want);
      await timed(
        "Prediction write",
        rx.properties.write
          ? rx.writeValueWithResponse(data)
          : rx.writeValueWithoutResponse(data),
        3000,
      );
      const ok = await timed("Prediction acknowledgement", reply, 2000).catch(
        () => undefined,
      );
      if (!this.signal.aborted)
        this.note(
          ok
            ? "Probe acknowledged · checking status"
            : "No success acknowledgement · checking status",
        );
    } catch (e) {
      if (this.signal.aborted) return;
      this.note(
        e instanceof DOMException && e.name === "SecurityError"
          ? "Prediction access missing. After the cook, disconnect and select the probe again."
          : "Probe prediction unavailable. Check the probe target. " +
              String(e),
        "blocked",
      );
      // A timed-out GATT operation may still own the connection.
      if (e instanceof BluetoothTimeout) throw e;
    } finally {
      this.ack = undefined;
    }
  }
}
