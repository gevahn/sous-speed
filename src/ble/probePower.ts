import type { ProbeUart } from "./probeUart";
import { BluetoothTimeout } from "./timed";

// Persist intent before writing so a dropped acknowledgement or page reload
// doesn't lose the obligation to restore a probe we changed.
export type PowerState = "owned" | "restore" | "none";
export class ProbePower {
  private target: boolean;
  private checks = 0;
  private attempted = false;
  private revision = 0;
  private verified = false;
  action = "";
  constructor(
    readonly id: string,
    private state: PowerState,
    private save: (state: PowerState) => boolean,
    private note: (text: string, verified: boolean) => void,
  ) {
    this.target = state !== "restore";
  }
  private remember(state: PowerState) {
    if (this.state === state) return true;
    if (!this.save(state)) return false;
    this.state = state;
    return true;
  }
  private show(text: string, action = "", verified = false) {
    this.action = action;
    this.verified = verified;
    this.note(text, verified);
  }
  disconnect() {
    this.revision++;
    this.show(
      this.state === "none"
        ? ""
        : "Probe disconnected · check power mode before storing.",
    );
  }
  reconnect() {
    this.revision++;
    this.show("Checking probe power mode…");
  }
  request(on: boolean) {
    this.revision++;
    this.target = on;
    if (!on && this.state === "owned") this.remember("restore");
    this.checks = 0;
    this.attempted = false;
    this.show(on ? "Checking Always On…" : "Checking Standby in Charger…");
  }
  restore() {
    if (this.state === "owned") this.request(false);
    else if (this.target && this.attempted) this.revision++;
  }
  get restoring() {
    return !this.target && !this.verified;
  }
  toggle() {
    this.request(this.verified ? !this.target : this.target);
  }
  ensureOn() {
    if (!this.target) this.request(true);
  }
  async status(
    b: Uint8Array,
    uart: Pick<ProbeUart, "setPower">,
    signal: AbortSignal,
  ) {
    if (signal.aborted) return;
    // Byte 49 also contains the radio power flag. Only bits 0–1 are mode.
    const mode = b.length >= 50 ? b[49] & 3 : 3;
    if (mode > 1 || (b[21] & 3) > 1) {
      this.show(
        "Power mode unavailable · check Always On in the Combustion app.",
      );
      return;
    }
    const on = this.target;
    const name = on ? "Always On" : "Standby in Charger";
    if (mode === Number(on)) {
      this.checks = 0;
      this.attempted = false;
      if (!on) this.remember("none");
      else if (this.state === "restore") this.remember("owned");
      this.show(
        "Probe · " + name + " verified",
        on ? "Standby in Charger" : "Enable Always On",
        true,
      );
      return;
    }
    const failed = () =>
      this.show(
        name + " unconfirmed · check the Combustion app.",
        "Retry " + name,
      );
    // A deliberate change in another app should not start a write loop.
    if (this.verified) {
      this.attempted = true;
      this.checks = 3;
    }
    if (this.attempted) {
      if (++this.checks >= 3) failed();
      else this.show("Verifying " + name + "…");
      return;
    }
    this.attempted = true;
    const revision = this.revision;
    const current = () => !signal.aborted && revision === this.revision;
    this.show("Setting " + name + "…");
    try {
      const ack = await uart.setPower(
        on,
        () => current() && (!on || this.remember("owned")),
      );
      if (current())
        this.show(
          ack
            ? "Verifying " + name + "…"
            : "No confirmation · checking " + name + "…",
        );
    } catch (e) {
      if (!current()) return;
      this.checks = 3;
      failed();
      // A timed-out GATT operation may still own the link. Keep attempted
      // across automatic reconnects so an optional write cannot cause a loop.
      if (e instanceof BluetoothTimeout) throw e;
    }
  }
}
