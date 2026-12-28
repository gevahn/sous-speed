import { test, expect, type Page } from "@playwright/test";
import { frame, integer, Cmd } from "../src/protocol/nano";
test("physical transport shows a candidate water reading but locks writes until matched", async ({
  page,
}) => {
  await page.clock.install();
  const water = [...integer(13230), 16, 4, 24, 0];
  const replies = {
    7: [...frame(Cmd.Units, integer(1))],
    5: [...frame(Cmd.Sensors, [10, water.length, ...water])],
    4: [...frame(Cmd.Target, integer(1400))],
  };
  await page.addInitScript((data: Record<number, number[]>) => {
    const rx = Object.assign(new EventTarget(), {
      value: new DataView(new ArrayBuffer(0)),
      startNotifications: async () => {},
    });
    let dropFirstSensorReply = true;
    const tx = {
      writeValueWithResponse: async (bytes: Uint8Array) => {
        if (bytes[2] === 5 && dropFirstSensorReply) {
          dropFirstSensorReply = false;
          return;
        }
        const payload = data[bytes[2]];
        if (!payload) throw Error("Unexpected command");
        rx.value = new DataView(Uint8Array.from(payload).buffer);
        rx.dispatchEvent(new Event("characteristicvaluechanged"));
      },
    };
    const service = {
      getCharacteristic: async (id: string) =>
        id.startsWith("0e140001")
          ? tx
          : id.startsWith("0e140002")
            ? rx
            : Object.assign(new EventTarget(), {
                startNotifications: async () => {},
              }),
    };
    const device = Object.assign(new EventTarget(), {
      id: sessionStorage.getItem("testNanoId") || "test",
      gatt: {
        connect: async () => ({ getPrimaryService: async () => service }),
      },
    });
    window.addEventListener("test-drop", () =>
      device.dispatchEvent(new Event("gattserverdisconnected")),
    );
    Object.defineProperty(navigator, "bluetooth", {
      value: { requestDevice: async () => device },
    });
  }, replies);
  await page.goto("/");
  await page.click("#nano");
  await page.clock.runFor(5200);
  await expect(page.locator("#water")).toHaveText("132.3°F");
  await expect(page.locator("#read")).toHaveText("140.0°F");
  await expect(page.locator("#apply")).toBeDisabled();
  await page.click("#scaleF");
  await expect(page.locator("#ns")).toHaveText("Online");
  await expect(page.locator("#apply")).toBeEnabled();
  await page.click("#diagLink");
  await expect(page.locator("pre")).toContainText(
    "Nano Sensors recovered after retry",
  );
  await expect(page.locator("pre")).toContainText(
    "Water sensor scale confirmed",
  );
  // The all-devices picker may return the already connected cooker.
  await page.click("#probe");
  await expect(page.locator("#pProgress")).toContainText("other connection");
  await expect(page.locator("#ns")).toHaveText("Online");
  await page.evaluate(() => window.dispatchEvent(new Event("test-drop")));
  await page.clock.runFor(1600);
  await expect(page.locator("#ns")).toHaveText("Online");
  await expect(page.locator("#scaleCard")).toBeHidden();
  await expect(page.locator("#water")).toHaveText("132.3°F");
  async function reopen(id: string) {
    await page.evaluate((id) => sessionStorage.setItem("testNanoId", id), id);
    await page.reload();
    await page.click("#nano");
    await page.clock.runFor(5200);
    await expect(page.locator("#water")).toHaveText("132.3°F");
  }
  await reopen("other");
  await expect(page.locator("#scaleCard")).toBeVisible();
  await expect(page.locator("#apply")).toBeDisabled();
  await reopen("test");
  await expect(page.locator("#scaleCard")).toBeHidden();
  await expect(page.locator("#apply")).toBeEnabled();
  await page.click("#diagLink");
  await page.click("#scaleReset");
  await expect(page.locator("#scaleCard")).toBeVisible();
  await reopen("test");
  await expect(page.locator("#apply")).toBeDisabled();
  await expect(page.locator("#scaleCard")).toBeVisible();
});
for (const mode of [
  "read",
  "notification",
  "fallback",
  "stall",
  "recover",
  "slowRead",
  "notifyAfterTimeout",
  "notifyOnly",
  "pollTimeout",
])
  test("probe after device selection: " + mode, async ({ page }) => {
    await page.clock.install();
    await page.addInitScript((mode) => {
      let attempts = 0,
        reads = 0,
        picks = 0;
      const view = new DataView(new ArrayBuffer(30));
      // Put the simulated cold spot at T2. The firmware reports T1.
      function setColdSpot(raw: number) {
        let packed = 0n;
        for (let i = 7; i >= 0; i--)
          packed = packed * 8192n + BigInt(i === 1 ? raw : 1000);
        for (let i = 8; i <= 20; i++) {
          view.setUint8(i, Number(packed & 255n));
          packed >>= 8n;
        }
        view.setUint8(23, 2);
      }
      setColdSpot(800);
      const ch = Object.assign(new EventTarget(), {
        properties: { read: true, notify: true },
        value: view,
        startNotifications: async () => {
          if (
            mode === "fallback" ||
            (mode === "notifyOnly" && reads === 0 && attempts === 1) ||
            (mode === "notifyAfterTimeout" && attempts === 3 && reads === 2)
          ) {
            setTimeout(
              () => ch.dispatchEvent(new Event("characteristicvaluechanged")),
              10,
            );
            return;
          }
          return new Promise(() => {});
        },
        readValue: async () => {
          reads++;
          if (mode === "recover" && attempts === 2) return view;
          if (mode === "slowRead" && attempts === 2)
            return new Promise((resolve) =>
              setTimeout(() => resolve(view), 11000),
            );
          if (mode === "pollTimeout") {
            if (reads === 1 || reads === 3) return view;
            if (reads >= 4) {
              view.setUint32(4, 1, true);
              setColdSpot(820);
              return view;
            }
          }
          if (mode === "fallback") throw Error("Read unavailable");
          if (mode === "read") {
            const seq = view.getUint32(4, true) + 1;
            view.setUint32(4, seq, true);
            setColdSpot(seq === 1 ? 800 : 820);
            view.setUint8(22, seq > 1 ? 1 : 0);
            ch.dispatchEvent(new Event("characteristicvaluechanged"));
            return view;
          }
          if (mode === "notification")
            setTimeout(
              () => ch.dispatchEvent(new Event("characteristicvaluechanged")),
              10,
            );
          return new Promise(() => {});
        },
      });
      const device = Object.assign(new EventTarget(), {
        id: "test",
        gatt: {
          connect: async () => {
            attempts++;
            return {
              getPrimaryService: async () => ({
                getCharacteristic: async () => ch,
              }),
            };
          },
          disconnect: () => {},
        },
      });
      Object.defineProperty(navigator, "bluetooth", {
        value: {
          requestDevice: async () => {
            if (++picks > 1) throw Error("Second picker");
            return device;
          },
        },
      });
    }, mode);
    await page.goto("/");
    if (mode === "notifyOnly") {
      await page.click("#diagLink");
      await page.check("#notifyProbe");
    }
    await page.click("#probe");
    if (mode === "stall") {
      await page.clock.runFor(49000);
      await expect(page.locator("#pProgress")).toContainText("timed out");
      await expect(page.locator("#probe")).toBeEnabled();
    } else if (mode === "notifyAfterTimeout" || mode === "slowRead") {
      await page.clock.runFor(mode === "slowRead" ? 26000 : 36000);
      await expect(page.locator("#ps")).toHaveText("Online");
      await expect(page.locator("#core")).toHaveText("68.0°F");
      await page.click("#diagLink");
      await expect(page.locator("pre")).toContainText(
        mode === "slowRead"
          ? "Reading status every 2 seconds"
          : "Receiving probe notifications",
      );
    } else if (mode === "recover") {
      await page.clock.runFor(8300);
      await expect(page.locator("#ps")).toHaveText("Retrying");
      await page.clock.runFor(6000);
      await expect(page.locator("#ps")).toHaveText("Online");
      await expect(page.locator("#core")).toHaveText("68.0°F");
    } else if (mode === "pollTimeout") {
      await expect(page.locator("#ps")).toHaveText("Online");
      await page.clock.runFor(16500);
      await expect(page.locator("#ps")).toHaveText("Stale");
      await expect(page.locator("#probeBattery")).toBeHidden();
      await expect(page.locator("#pProgress")).toContainText(
        "last reading repeated",
      );
      await expect(page.locator("#core")).not.toContainText("68.0");
      await page.clock.runFor(2200);
      await expect(page.locator("#core")).toHaveText("69.8°F");
    } else {
      await expect(page.locator("#ps")).toHaveText("Online");
      await expect(page.locator("#core")).toHaveText("68.0°F");
      if (mode === "read") {
        await expect(page.locator("#probeBattery")).toHaveText("Battery OK");
        await page.clock.runFor(2200);
        await expect(page.locator("#probeBattery")).toHaveText("Battery low");
        await expect(page.locator("#sensor")).toContainText("T2");
        await expect(page.locator("#core")).toHaveText("69.8°F");
        await page.click("#diagLink");
        await expect(page.locator("pre")).toContainText(
          "Reading status every 2 seconds",
        );
        expect((await page.innerText("pre")).match(/PROBE /g)).toHaveLength(2);
      }
    }
  });
test("Nano Start with a latched timer flag keeps calibrating until a new expiry", async ({
  page,
}) => {
  await page.clock.install();
  const water = [...integer(13230), 16, 4, 24, 0];
  const sensors = (rpm: number) => {
    const motor = [...integer(rpm), 16, 2, 24, 7];
    return [
      ...frame(Cmd.Sensors, [
        10,
        water.length,
        ...water,
        10,
        motor.length,
        ...motor,
      ]),
    ];
  };
  const flags = (before: number, after: number) => [
    ...frame(27, [...integer(before), 16, ...integer(after).slice(1)]),
  ];
  await page.addInitScript(
    (data) => {
      const channel = () =>
        Object.assign(new EventTarget(), {
          value: new DataView(new ArrayBuffer(0)),
          startNotifications: async () => {},
        });
      const rx = channel(),
        events = channel();
      function send(ch: typeof rx, packet: number[]) {
        ch.value = new DataView(Uint8Array.from(packet).buffer);
        ch.dispatchEvent(new Event("characteristicvaluechanged"));
      }
      let running = false;
      const tx = {
        writeValueWithResponse: async (bytes: Uint8Array) => {
          const cmd = bytes[2];
          if (cmd === 10) {
            running = true;
            send(events, data.latched);
          }
          if (cmd === 11) running = false;
          send(rx, cmd === 5 && running ? data.motor : data.replies[cmd]);
        },
      };
      const service = {
        getCharacteristic: async (id: string) =>
          id.startsWith("0e140001")
            ? tx
            : id.startsWith("0e140002")
              ? rx
              : events,
      };
      const device = Object.assign(new EventTarget(), {
        id: "nano",
        gatt: {
          connect: async () => ({ getPrimaryService: async () => service }),
        },
      });
      Object.defineProperty(navigator, "bluetooth", {
        value: { requestDevice: async () => device },
      });
      window.addEventListener("expire", () => {
        send(events, data.cleared);
        send(events, data.expired);
      });
    },
    {
      latched: flags(8192, 8194),
      cleared: flags(8194, 2),
      expired: flags(2, 8194),
      motor: sensors(1100),
      replies: {
        3: [...frame(Cmd.Set)],
        4: [...frame(Cmd.Target, integer(1450))],
        5: sensors(0),
        7: [...frame(Cmd.Units, integer(1))],
        10: [...frame(Cmd.Start)],
        11: [...frame(Cmd.Stop)],
      } as Record<number, number[]>,
    },
  );
  await page.goto("/");
  await page.click("[data-page=cal]");
  await page.click("#potConnect");
  await page.click("#scaleF");
  await expect(page.locator("#heat")).toBeEnabled();
  page.once("dialog", (dialog) => dialog.accept());
  await page.click("#heat");
  await page.clock.runFor(6500);
  await expect(page.locator("#coolPhase")).toHaveText("Heating");
  await page.click("#diagLink");
  await expect(page.locator("pre")).toContainText("timer expiry unchanged");
  await page.evaluate(() => window.dispatchEvent(new Event("expire")));
  await expect(page.locator("#fit")).toContainText("Nano timer expired");
  await expect(page.locator("#fit")).toContainText("Stop acknowledged");
  await expect(page.locator("#state")).toHaveText("Idle");
});
test("one-tap reconnect requests both saved devices and leaves pickers on failure", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const devices = ["Nano", "Probe"].map((id) => {
      localStorage.setItem("sous-speed:v2:livelast" + id, JSON.stringify(id));
      return Object.assign(new EventTarget(), {
        id,
        gatt: {
          connect: async () => {
            sessionStorage.setItem(id, "tried");
            throw Error("offline");
          },
          disconnect: () => {},
        },
      });
    });
    Object.defineProperty(navigator, "bluetooth", {
      value: { getDevices: async () => devices },
    });
  });
  await page.goto("/");
  await page.click("#reconnect");
  for (const id of ["nano", "probe"])
    await expect(page.locator("#" + id)).toBeEnabled();
  expect(
    await page.evaluate(() => [sessionStorage.Nano, sessionStorage.Probe]),
  ).toEqual(["tried", "tried"]);
  await expect(page.locator("#begin")).toBeDisabled();
});
test("another tab owning the device prevents GATT access", async ({
  page,
  context,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "bluetooth", {
      value: {
        requestDevice: async () =>
          Object.assign(new EventTarget(), {
            id: "owned",
            gatt: {
              connect: async () => {
                throw Error("unexpected connect");
              },
              disconnect: () => sessionStorage.setItem("disconnected", "yes"),
            },
          }),
      },
    });
  });
  const owner = await context.newPage();
  await owner.goto("/");
  await owner.evaluate(
    () =>
      new Promise<void>((resolve) => {
        void navigator.locks.request("sous-speed:owned", () => {
          resolve();
          return new Promise(() => {});
        });
      }),
  );
  await page.goto("/");
  await page.click("#nano");
  await expect(page.locator("#nProgress")).toContainText(
    "other Sous Speed tab",
  );
  expect(
    await page.evaluate(() => sessionStorage.getItem("disconnected")),
  ).toBeNull();
  await owner.close();
});

test("setup retries once and offers the selected probe without a second picker", async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    let opens = 0,
      picks = 0;
    const b = new DataView(new ArrayBuffer(30));
    b.setUint8(23, 2);
    const ch = Object.assign(new EventTarget(), {
      properties: { read: true },
      readValue: async () => b,
    });
    const d = Object.assign(new EventTarget(), {
      id: "probe",
      gatt: {
        disconnect() {},
        async connect() {
          if (++opens <= 2)
            throw new DOMException("Link not available", "NetworkError");
          return {
            getPrimaryService: async () => ({
              getCharacteristic: async () => ch,
            }),
          };
        },
      },
    });
    Object.defineProperty(navigator, "bluetooth", {
      value: {
        requestDevice: async () => {
          if (++picks > 1) throw Error("Unexpected picker");
          return d;
        },
      },
    });
  });
  await page.goto("/");
  await page.click("#probe");
  await expect(page.locator("#pProgress")).toContainText(
    "retrying the same probe",
  );
  await page.clock.runFor(3500);
  await expect(page.locator("#pProgress")).toContainText(
    "waiting for Bluetooth",
  );
  await page.clock.runFor(3000);
  await expect(page.locator("#pProgress")).toContainText(
    "could not open a session",
  );
  await page.click("#retryProbe");
  await page.clock.runFor(6200);
  await expect(page.locator("#ps")).toHaveText("Online");
  await expect(page.locator("#retryProbe")).toBeHidden();
});
async function connectHold(page: Page, logged = false) {
  await page.clock.install();
  await page.setViewportSize({ width: 375, height: 812 });
  const bath = [...integer(1555), 16, 1, 24, 0],
    motor = [...integer(158), 16, 2, 24, 7];
  await page.addInitScript(
    (replies: Record<number, number[]>) => {
      const rx = Object.assign(new EventTarget(), {
        value: new DataView(new ArrayBuffer(0)),
        startNotifications: async () => {},
      });
      const tx = {
        writeValueWithResponse: async (bytes: Uint8Array) => {
          const cmd = bytes[2];
          if (![4, 5, 7].includes(cmd)) {
            sessionStorage.unexpected = String(cmd);
            throw Error("Unexpected heater command");
          }
          rx.value = new DataView(
            Uint8Array.from(
              replies[cmd === 4 ? Number(sessionStorage.dial || 1550) : cmd],
            ).buffer,
          );
          rx.dispatchEvent(new Event("characteristicvaluechanged"));
        },
      };
      const historyOut = Object.assign(new EventTarget(), {
        startNotifications: async () => {},
        value: new DataView(new ArrayBuffer(31)),
      });
      const historyIn = {
        properties: { write: true },
        writeValueWithResponse: async (bytes: Uint8Array) => {
          if (bytes[4] !== 4) throw Error("Unexpected probe command");
          if (sessionStorage.noLogs) throw Error("No log transport");
          const req = new DataView(bytes.buffer, bytes.byteOffset);
          const start = req.getUint32(6, true),
            end = req.getUint32(10, true);
          sessionStorage.logRows = String(
            Number(sessionStorage.logRows || 0) + end - start + 1,
          );
          for (let seq = start; seq <= end; seq++) {
            const data = new Uint8Array(31);
            data.set([202, 254, 0, 0, 4, 1, 24]);
            const v = new DataView(data.buffer);
            v.setUint32(7, seq, true);
            let packed = 0n;
            for (let k = 0; k < 8; k++) packed |= 1766n << BigInt(k * 13);
            for (let k = 11; k < 24; k++) {
              data[k] = Number(packed & 255n);
              packed >>= 8n;
            }
            let crc = 65535;
            for (const b of data.slice(4)) {
              crc ^= b << 8;
              for (let k = 0; k < 8; k++)
                crc = ((crc << 1) ^ (crc & 32768 ? 4129 : 0)) & 65535;
            }
            v.setUint16(2, crc, true);
            historyOut.value = v;
            historyOut.dispatchEvent(new Event("characteristicvaluechanged"));
          }
        },
      };
      const status = Object.assign(new EventTarget(), {
        properties: { read: true },
        readValue: async () => {
          const b = new DataView(new ArrayBuffer(100));
          ++seq;
          sessionStorage.reads = String(seq);
          b.setUint32(
            4,
            sessionStorage.logs
              ? 100 + Math.floor((Date.now() - epoch) / 5000)
              : seq,
            true,
          );
          if (sessionStorage.logs) {
            b.setUint32(94, 42, true);
            b.setUint16(98, 5000, true);
            b.setUint8(49, 1);
            b.setUint8(24, 50);
          }
          b.setUint8(23, 2);
          let packed = 0n;
          for (let i = 0; i < 8; i++)
            packed |=
              (sessionStorage.floatBag && i >= 6 ? 1710n : 1766n) <<
              BigInt(i * 13);
          for (let i = 8; i < 21; i++) {
            b.setUint8(i, Number(packed & 255n));
            packed >>= 8n;
          }
          return b;
        },
      });
      const epoch = Date.now();
      let seq = 0;
      Object.defineProperty(navigator, "bluetooth", {
        value: {
          requestDevice: async ({ optionalServices }: RequestDeviceOptions) => {
            const nano = String(optionalServices?.[0]).startsWith("0e14");
            const channel = async (id: string) =>
              !nano
                ? id.startsWith("6e400002")
                  ? historyIn
                  : id.startsWith("6e400003")
                    ? historyOut
                    : status
                : id.startsWith("0e140001")
                  ? tx
                  : id.startsWith("0e140002")
                    ? rx
                    : Object.assign(new EventTarget(), {
                        startNotifications: async () => {},
                      });
            return Object.assign(new EventTarget(), {
              id: nano ? "nano" : "probe",
              gatt: {
                getPrimaryService: async () => ({ getCharacteristic: channel }),
                connect: async () => ({
                  getPrimaryService: async () => ({
                    getCharacteristic: channel,
                  }),
                }),
              },
            });
          },
        },
      });
    },
    Object.fromEntries([
      [7, [...frame(Cmd.Units, integer(1))]],
      [
        5,
        [
          ...frame(Cmd.Sensors, [
            10,
            bath.length,
            ...bath,
            10,
            motor.length,
            ...motor,
          ]),
        ],
      ],
      ...[1550, 1555, 1560, 1650].map((t) => [
        t,
        [...frame(Cmd.Target, integer(t))],
      ]),
    ]),
  );
  await page.goto("/");
  await page.click("[data-page=cook]");
  await page.click("#longMode");
  await page.click("#nano");
  if (logged) await page.evaluate(() => (sessionStorage.logs = "1"));
  await page.click("#probe");
  await page.selectOption("#holdSensor", "2");
  page.on("dialog", (d) => d.accept());
}
test("a physical Nano trim keeps T3 timing at the original goal without a heater write", async ({
  page,
}) => {
  await connectHold(page);
  await page.click("#holdStart");
  await page.clock.runFor(16000);
  const before = await page.innerText("#heldTime");
  expect(before).not.toBe("00:00:00");
  async function dial(t: number) {
    await page.evaluate((v) => (sessionStorage.dial = String(v)), t);
    await page.clock.runFor(11000);
  }
  await dial(1555);
  await expect(page.locator("#holdTotal")).toContainText(
    "24 h at 155.0°F · Nano set to 155.5°F",
  );
  await expect(page.locator("#holdPin")).toHaveText("Locked T3");
  await expect(page.locator("#heldTime")).not.toHaveText(before);
  await expect(page.locator("#holdEvents")).toContainText(
    "Nano adjusted to 155.5°F",
  );
  await dial(1560);
  await expect(page.locator("#holdPhase")).toHaveText("Monitoring");
  await expect(page.locator("dialog")).not.toBeVisible();
  const elapsed = await page.innerText("#heldTime");
  await dial(1650);
  await expect(page.locator("#heldTime")).not.toHaveText(elapsed);
  await expect(page.locator("#holdRules")).toContainText("150.0°F–160.0°F");
  await expect(page.locator("#holdPhase")).toHaveText("Monitoring");
  await page.clock.runFor(130000);
  await page.evaluate(() => (sessionStorage.floatBag = "1"));
  await page.clock.runFor(42000);
  await expect(page.locator("#alarm")).toContainText("Possible floating bag");
  await expect(page.locator("#holdStatus")).toContainText(
    "Check bag immersion",
  );
  await expect(page.locator("#holdPhase")).toHaveText("Monitoring");
  expect(await page.evaluate(() => sessionStorage.unexpected)).toBeUndefined();
});

for (const minutes of [1, 5])
  test(
    "probe log check-in every " +
      minutes +
      " min recovers time without stale alarms",
    async ({ page }) => {
      await connectHold(page, true);
      await page.check("#holdSlow");
      await page.selectOption("#holdMinutes", String(minutes));
      await page.click("#holdStart");
      await page.clock.runFor(12000);
      const reads = () => page.evaluate(() => Number(sessionStorage.reads));
      const before = await reads();
      await page.clock.runFor(minutes * 60000 - 16000);
      expect(await reads()).toBe(before);
      await page.clock.runFor(24000);
      expect(await reads()).toBe(before + 1);
      expect(
        await page.evaluate(() => Number(sessionStorage.logRows)),
      ).toBeGreaterThanOrEqual(minutes * 12 - 1);
      await expect(page.locator("#holdRecovered")).toContainText(
        "recovered readings",
      );
      await expect(page.locator("#holdPhase")).toHaveText("Monitoring");
      await expect(page.locator("dialog")).not.toBeVisible();
      const saved = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("sous-speed:v2:livelong")!),
      );
      expect(saved.verified).toBeGreaterThanOrEqual(minutes * 60000 - 25000);
      expect(saved.verified + (saved.estimated ?? 0)).toBeLessThanOrEqual(
        minutes * 60000 + 20000,
      );
      await page.uncheck("#holdSlow");
      await page.clock.runFor(9500);
      expect(await reads()).toBeGreaterThan(before + 1);
      expect(
        await page.evaluate(() => sessionStorage.unexpected),
      ).toBeUndefined();
    },
  );

test("an unavailable log falls back to frequent reads and warns", async ({
  page,
}) => {
  await connectHold(page, true);
  await page.evaluate(() => (sessionStorage.noLogs = "1"));
  await page.check("#holdSlow");
  await page.click("#holdStart");
  await page.clock.runFor(82000);
  await expect(page.locator("#alarm")).toContainText("Probe log unavailable");
  expect(
    await page.evaluate(() => Number(sessionStorage.reads)),
  ).toBeGreaterThan(5);
});
