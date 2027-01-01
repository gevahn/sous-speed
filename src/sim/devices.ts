import { Cmd, frame, integer } from "../protocol/nano";
import type { Request, Log } from "../ble/link";
export function simulator(log: Log, early = false) {
  let untilImmersion = early ? 15 : 0,
    water = 43,
    core = 24,
    target = 550,
    running = false,
    timer = 0;
  function advance() {
    water += running
      ? Math.max(-0.08, Math.min(0.24, (target / 10 - water) * 0.05))
      : (21 - water) * 0.001;
    if (running && untilImmersion) untilImmersion--;
    if (!untilImmersion) core += (water - core) * 0.012;
    if (timer && Date.now() >= timer) {
      timer = 0;
      running = false;
    }
  }
  let reference: boolean | undefined;
  function sample() {
    const b = new Uint8Array(30);
    const reading = reference === undefined ? core : reference ? 0 : water;
    const handle = untilImmersion ? reading : water;
    let n = 0n;
    for (let i = 7; i >= 0; i--)
      n =
        n * 8192n +
        BigInt(
          Math.round((20 + reading + (handle - reading) * (i / 7) ** 3) * 20),
        );
    for (let i = 8; i <= 20; i++) {
      b[i] = Number(n & 255n);
      n >>= 8n;
    }
    b[22] = (3 << 4) | (3 << 6); // T7 surface, T8 ambient
    b[23] = 2;
    const estimate = BigInt(Math.round((reading + 20) * 10)) << 45n;
    for (let i = 0; i < 7; i++)
      b[23 + i] |= Number((estimate >> BigInt(8 * i)) & 255n);
    return b;
  }
  const ask: Request = async (cmd, arg) => {
    log("TX", frame(cmd, arg === undefined ? [] : integer(arg)));
    let data: number[] = [];
    function sensor(v: number, u: number, t: number) {
      const fields = [...integer(v), 16, u, 24, t];
      return [10, fields.length, ...fields];
    }
    switch (cmd) {
      case Cmd.Start:
        running = true;
        break;
      case Cmd.Stop:
        running = false;
        timer = 0;
        break;
      case Cmd.Units:
        data = integer(0);
        break;
      case Cmd.Target:
        data = integer(target);
        break;
      case Cmd.Set:
        target = arg!;
        break;
      case Cmd.Timer:
        timer = Date.now() + arg! * 60000;
        break;
      case Cmd.Minutes:
        data = integer(
          Math.max(0, Math.floor(Math.ceil((timer - Date.now()) / 1000) / 60)),
        );
        break;
      case Cmd.Sensors:
        data = [
          ...sensor(Math.round(water * 10), 0, 0),
          ...sensor(running ? 300 : 0, 2, 7),
        ];
        break;
    }
    log("RX", frame(cmd, data));
    return Uint8Array.from(data);
  };
  return {
    reference: (ice?: boolean) => {
      reference = ice;
    },
    advance,
    sample,
    ask,
    dial(c: number) {
      target = Math.max(0, Math.round(10 * c));
      running = true;
    },
  };
}
