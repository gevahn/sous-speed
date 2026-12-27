import { expect, test } from "@playwright/test";

test("connection verifies Always On before bagging and allows standby without a Nano", async ({
  page,
}) => {
  await page.clock.install();
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() => {
    const view = new DataView(new ArrayBuffer(100));
    view.setUint8(49, 4);
    const status = Object.assign(new EventTarget(), {
      properties: { read: true },
      readValue: async () => view,
    });
    const tx = Object.assign(new EventTarget(), {
      startNotifications: async () => {},
      value: new DataView(Uint8Array.of(202, 254, 60, 97, 9, 1, 0).buffer),
    });
    const rx = {
      properties: { write: true },
      writeValueWithResponse: async (data: Uint8Array) => {
        if (data[4] !== 9) throw Error("Unexpected probe command");
        sessionStorage.writes = (sessionStorage.writes || "") + data[6];
        view.setUint8(49, 4 | data[6]);
        tx.dispatchEvent(new Event("characteristicvaluechanged"));
      },
    };
    const device = Object.assign(new EventTarget(), {
      id: "probe",
      gatt: {
        connect: async () => device.gatt,
        getPrimaryService: async () => ({
          getCharacteristic: async (id: string) =>
            id.startsWith("6e400002")
              ? rx
              : id.startsWith("6e400003")
                ? tx
                : status,
        }),
        disconnect: () =>
          device.dispatchEvent(new Event("gattserverdisconnected")),
      },
    });
    Object.defineProperty(navigator, "bluetooth", {
      value: { requestDevice: async () => device },
    });
  });
  await page.goto("/");
  await page.click("#probe");
  await expect(page.locator("#powerNote")).toContainText("Verifying Always On");
  await page.clock.runFor(2200);
  await expect(page.locator("#powerNote")).toContainText("Always On verified");
  expect(
    await page.evaluate(() => document.body.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await page.click("#powerAction");
  await page.clock.runFor(4200);
  await expect(page.locator("#powerNote")).toContainText(
    "Standby in Charger verified",
  );
  expect(await page.evaluate(() => sessionStorage.writes)).toBe("10");
  await page.click("#probe");
  await expect(page.locator("#powerNote")).toBeEmpty();
});
