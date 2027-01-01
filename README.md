# Sous Speed

Inspired by Chris Young’s video [SOUS SPEED: Sous Vide But 4X Faster](https://www.youtube.com/watch?v=GapkjSTx3Ao).

[Open in Chrome on Android](https://darkcorners.dev/sous-speed/) · [Try the demo without hardware](https://darkcorners.dev/sous-speed/?mock=1)

Sous Speed connects an Anova Nano and a Combustion Predictive Thermometer over Web Bluetooth. For a steak, it starts the bath hotter than the target and turns it down as the center warms up. The Nano can heat water but can’t actively cool it, so the app measures how fast your particular pot loses heat. For a long cook, it holds the bath steady and tracks how long the meat actually spends at temperature.

> **Experimental. Start with plain water and stay nearby.** Keep one tab open and visible on a powered phone. Alarms run on that phone only. If Bluetooth drops or Chrome suspends the page, the Nano can keep heating at its last setting. Always check that the motor stops. If in doubt, stop it on the cooker.

## Connect the devices

Close the Anova and Combustion apps. With the probe dry and out of the bag, tap **Connect probe** and select the thermometer. Wait for **Always On verified** before bagging. Meat juices can bridge the charging contacts and put the probe to sleep. If verification fails, set [Always On in the Combustion app](https://combustioninc.gorgias.help/en-US/combustion-app-always-on-mode-1268555) and reconnect.

Tap **Connect cooker**. Next time, use **Reconnect both devices** if Chrome offers it.

The probe reports **Battery OK** or **Battery low** beside the core temperature. [Combustion’s Bluetooth protocol](https://github.com/combustion-inc/combustion-documentation/blob/main/probe_ble_specification.rst#battery-status-and-virtual-sensors) provides no percentage in the status packet. Charge the probe before a long cook even if it says OK.

Check the Nano reading against its display. The °F/°C switch applies to both devices. **Manual** lets you set the bath temperature independently of the recipe.

Before putting the probe in a bag or bath, [check what your probe generation supports](https://combustion.inc/products/predictive-thermometer). Insert it through the thickest part of the meat, clear of bone. The diagram highlights the coldest eligible sensor in blue. An air pocket can fool it. Tap the sensor nearest the center if the suggestion looks wrong. Once you lock it, the green ring stays on that sensor for the rest of the cook.

## Speed cook

Two one-time checks in **Calibration** get you ready for automatic control.

1. **Guided hardware test** checks the probe in ice and warm water, tests both connections for an hour and walks through setpoint changes, the timer and a downward ramp around 140°F. The final check involves closing the tab and stopping the Nano by hand. Use **Already done · Skip** to record a previous observation for the same devices.
2. **Pot cooldown** needs just the idle, verified Nano. Check the volume, lid, sleeve and fan settings. The app heats to 145°F, lowers the setpoint to 120°F, measures the drop to 125°F, saves the curve and requests a stop. Repeat when your setup changes.

In **Cook**, choose the cut, center temperature, thickness and calibrated pot. Move **Speed & evenness** all the way left for a constant bath. A gentle boost of +4°F caps a 134°F cook at 138°F or lower. Moving toward speed allows a hotter bath and a warmer outer layer. The center target stays the same. [Preview the tradeoff](https://darkcorners.dev/sous-speed/?mock=1&preview=1).

The **1½-inch steak · 10 L with fan** preset assumes an open, unsleeved tub and a fan running throughout. Keep the fan and cord clear of water. For a bath without a fan, choose **Custom**.

With the Nano idle, tap **Start automatic**. Check the suggested sensor during preheat. When the bath is ready, add the food and tap **Food added · Lock T…**. If you add food early, tap **Already in bath**. When the handle and core warm together, the app can also detect insertion and lock the selected sensor automatically. Check the locked channel. During heat-up, the controller uses the measured bath rise and core readings to adjust how high to boost. After 30 seconds without a valid core reading, control pauses. Resuming uses the final bath target only.

## Long cook

[Try the shank demo](https://darkcorners.dev/sous-speed/?mock=1&long=1). The default is cross-cut beef shank at 155°F for 24 hours. You can change both settings. No pot calibration is needed.

Charge the probe, clear the Nano timer and tap **Test alarm**. Check the sensor, then start a constant bath or monitor a Nano already running.

- The clock counts when the bath and core are both within 5°F of the original target (150–160°F for this shank). It shows measured, estimated and probe-only time separately and alerts when their sum reaches your goal. The Nano keeps holding until you stop it.
- If the probe drops, the app estimates the core from the last locked reading and the live bath. It uses a 2-inch slab until it can fit a heating rate from your cook. This approximation can be inaccurate for bone-in cuts and long gaps. Check the bag if the probe stays offline. Fresh readings from the locked sensor take over automatically.
- Adjust the Nano dial freely. The app logs the setting and keeps monitoring. Only the temperatures determine which intervals count.
- After warmup, a drop below 150°F for 30 seconds triggers a warning. Below 140°F or above 160°F, the app alerts immediately. Out-of-range time is excluded from the first reading. If the bath stays steady but the core cools, check for a floating bag or shifted probe. During a dropout, the model assumes the meat stays submerged and can miss this.
- **Possible floating bag** means T7 or T8 has cooled relative to both the bath and core for 30 seconds after settling. Check immersion and probe placement. Timing continues. A warm lid, a submerged handle or a probe outage can hide a floating bag.
- Check the water level throughout. The app alerts after a minute without the probe. Loss of the Nano pauses monitoring. A reported low-water or leak fault triggers an alarm and a stop request.
- **Low power · allow screen sleep** can be enabled before or during a long cook. Choose **Every minute** (default), **Every 5 minutes** or **Frequent reads**. The app keeps the Bluetooth connection open. Scheduled checks require a direct connection and a usable probe log. With notifications or unavailable logs, the app continues frequent monitoring. Nano polling slows from 5 to about 10 seconds. Chrome can freeze the page, disconnect Bluetooth or delay alarms while the screen is off. Keep the page visible for live alerts.
- Between scheduled checks, the timer shows estimated time. Each check retrieves the missing probe records in batches of up to 60 and replaces estimates where records align. Probe alerts can arrive a check-in late. Fewer direct reads may save power, but the probe still logs and transfers its measurements.
- On return, the app checks the Nano and requests missing records from the same probe session. During screen-off gaps without bath history, consecutive in-range readings from the locked sensor count as **probe only**. Missing or misaligned records earn no time. If Chrome discarded the page, reconnect the devices and resume. A low battery flag cannot tell you how many hours remain.
- Progress saves locally every 10 seconds. After a pause or reload, check the cooker and food, reconnect the same devices and choose **Resume monitoring**. The Nano must still be running.
- After a gap, the app looks for missing readings in the same probe session and shows the locked sensor’s temperature range. When the log and saved bath readings overlap, measured time replaces the estimate. The timer can go up or down. Unmatched time stays estimated. Open **Backfill** to compare the original model against the locked sensor and see the average and worst errors. Tap **Recovered readings CSV** during the cook or **Logs → Latest recovered probe readings · CSV** after stopping or archiving.

Presets are cooking preferences. The app can’t verify pasteurization. [FoodSafety.gov](https://www.foodsafety.gov/food-safety-charts/safe-minimum-internal-temperatures) recommends 145°F plus three minutes of rest for whole beef steaks and 165°F for poultry.

## If the probe acts up

**Stuck connecting?** After a drop, the app waits six seconds between attempts. If direct reads stall during recovery, it tries notifications, then returns to direct reads if notifications fail. **Stop retrying probe** cancels the next attempt. If initial pairing fails, tap **Retry this probe**. Use **Connect probe** to pick another device or renew missing permissions.

**Only the tip reads?** Tap **Prepare probe** to request a prediction target without starting the Nano. Wait for all eight sensors. Cooks set a prediction target if none exists. Stay connected after stopping until the app restores any prediction and power settings it changed. If Always On was already enabled, or you connected without cooking, tap **Standby in Charger** before storing the probe. Use **Restore probe** if prompted.

**Probe signal low** appears after several weak broadcasts and clears when reception improves. It requires Chrome to expose Bluetooth signal strength. The alert leaves the cook running.

**Readings keep dropping?** Open [Bluetooth diagnostics](https://darkcorners.dev/sous-speed/?diagnostics=1) in Calibration before connecting. Tap **Compare for 60 seconds** and try once in air and once in cooking position. Compare **distinct full samples** and **longest gap**. Broadcasts can repeat a measurement and never drive control. Chrome may require its experimental Web Platform features flag to receive them.

Use **Copy summary** to share the comparison. Review raw logs for device IDs before sharing. Sessions and calibrations live in this browser. Export before clearing site data. CSV temperatures are in Celsius.

## Development

`src/main.ts` connects the interface (`ui/`), device communication (`ble/` and `protocol/`), hardware checks (`calibration/`), cooking logic (`control/`) and simulator (`sim/`). Unit tests sit beside the code they cover. Browser tests live in `tests/`.

Build and analysis scripts live in `scripts/`. The `results/` folder contains [steak benchmarks](results/steak/), [parameter sweeps](results/sweeps/) and [historical runs](results/archive/).

Use Node 22 and Chrome. Run `npm ci` and `npm run dev`, then open the localhost URL. Web Bluetooth requires localhost or HTTPS. Pushes to the default branch deploy to GitHub Pages.

```sh
npm test
npm run build
npx playwright test
```

The demo speeds up synthetic readings. For cooking times, see the [thermal model](DESIGN.md#16-fan-cooled-steak-benchmark) and [simulation using a measured 10 L bath](https://darkcorners.dev/sous-speed/?mock=1&bath=1). Only the cooling curve came from the real bath.

Run `npm run benchmark` for [performance](results/steak/performance.csv) and `npm run faults` for [failure tests](results/steak/faults.csv). To analyze a session, run `npm run replay -- path/to/session.csv` for a cook or `npm run fit-bath -- path/to/session.csv` for a cooldown.
