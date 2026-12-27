import { probe } from "../protocol/probe";
import { BluetoothTimeout } from "./timed";
import { ProbeUart, command } from "./probeUart";
export { predictionService } from "./probeUart";
export function predictionPacket(raw: number) {
  if (!Number.isInteger(raw) || raw < 0 || raw > 1023)
    throw Error("Invalid probe setpoint");
  const word = raw ? raw | 1024 : 0;
  return command(5, [word & 255, word >> 8]);
}

// One session per GATT connection. Called only between status operations.
export class Prediction extends ProbeUart {
  private sent?: number;
  private checks = 0;
  private keepExisting = false;
  constructor(
    device: BluetoothDevice,
    signal: AbortSignal,
    private desired: () => number | undefined,
    private owned: () => number,
    private save: (raw: number) => boolean,
    private note: (msg: string, state?: "blocked" | "done") => void,
  ) {
    super(device, signal);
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
      this.sent = want;
      this.checks = 0;
      this.note(
        want ? "Setting probe prediction" : "Restoring probe prediction",
      );
      const data = predictionPacket(want);
      const ok = await this.exchange(rx, data, (b) => b.length === 0);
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
    }
  }
}
