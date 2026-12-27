# Sous Speed

[Open Sous Speed](https://darkcorners.dev/sous-speed/) in Android Chrome or [try the separate simulation](https://darkcorners.dev/sous-speed/?mock=1).

Experimental Anova Nano controller with a Combustion Predictive Thermometer. Hardware has not been validated. Use plain water first and stay with the equipment. A dropped connection, background tab or dead phone can leave the heater running at its last setpoint. Stop at the cooker if in doubt.

## Long cook

Open **Cook → Long cook** or [try the shank simulation](https://darkcorners.dev/sous-speed/?mock=1&long=1). The cross-cut beef shank preset starts at 155°F and 24 hours. These are editable preferences, not a validated food safety schedule. Confirm that your probe supports the intended immersion. Charge it, clear the Nano timer, insert the probe into meat clear of bone, and check the proposed sensor. Tap **Test alarm** to check audio on your phone.

Start a constant bath or monitor a running Nano already at the requested setpoint. Long cook uses the same verified device readings as Manual and bypasses the speed planner and cooling calibration. It locks the selected channel. No boost, countdown command or automatic stop at the time goal. The timer counts cumulative intervals bounded by fresh readings with both core and bath within ±1°F. It continues beyond the goal. Warmup, excursions and monitoring gaps do not count. An interruption can affect the food even when its time is excluded.

The app records excursions immediately and alarms after 30 seconds out of range once warmed. It also alerts on low probe battery, prolonged warmup, lost monitoring, cooker issues and completion. Unacknowledged long-cook alerts repeat while the page runs. Leave the phone powered with this tab visible. Chrome can suspend background pages. There are no remote alerts. A closed tab or dead phone can leave the Nano running without monitoring.

Progress is checkpointed locally every 10 seconds. After interruption, check the food and cooker, reconnect the same devices, and review the gap. **Resume monitoring** requires the running Nano at the same target and never starts the motor. Each resumed segment has its own graph, events and CSV with cumulative verified seconds. Stop on the Nano if the app cannot confirm Stop.

## Repeat a cook

Open **Cook**. Connect the Nano and probe, or tap **Reconnect both devices** when the browser makes both saved devices available. The app remembers the last Cook or Manual tab on this browser. Manual temperature changes are separate from the recipe.

Check the cut, target, pot, thickness and speed. **Start automatic** shows the setup before heating. During preheat choose a different in-meat channel if the coldest reading is in air. When the bath is ready, add the food and tap **Food added · Lock T…**. The app keeps that sensor until the session ends. **Stop** stays available across tabs. Confirm the motor has stopped on the cooker.

A paused session can resume at the final target only. Stop clears the session. Reconnecting an interrupted session can restore its final setpoint but never sends Start by itself. Only one tab at a time can own each device in browsers with Web Locks.

## Fan-cooled steak preset

Under Cook, choose **1½-inch steak · 10 L with fan**. It sets 130°F, a 1½-inch thickness hint and up to 12°F of headroom. It expects one steak starting near 40°F and an open, unsleeved 10 L tub with a continuously running fan. Keep the fan and cord clear of water. Calibrate that exact setup first. A different fan or water level changes the expected time. The preset uses the planner with a slower ramp. Changing profiles does not send a command.

The [simulation notes](DESIGN.md#16-fan-cooled-steak-benchmark) distinguish actual center arrival from the dashboard ETA, which estimates time to within 1°F. The interactive demo uses accelerated synthetic readings. It is not the timed thermal benchmark.

## Run

Use Node 20.18 or 22 and Chrome. Run `npm ci`, then `npm run dev`. Open the localhost URL and choose **Try simulation**. The demo uses synthetic measurements and a countdown. It does not predict actual cooking times or firmware timer behavior.

Run `npm test`, `npm run build` and `npx playwright test`. The production build in dist includes an offline cache. Use HTTPS or GitHub Pages with GitHub Actions as its deployment source. The workflow publishes pushes to the default branch. For Android Chrome over USB, use Chrome DevTools port forwarding to forward port 5173 to localhost:5173 and open http://localhost:5173 on the phone.

## Probe recovery and cooking mode

Choose **Connect probe** once after upgrading if Chrome reports missing prediction access. An older saved device grant may only allow temperature reads. Connecting alone does not set a target. If the probe reports only its tip, tap **Prepare probe** to request the displayed prediction temperature without starting the Nano. Wait for a fresh full reading and check the proposed core.

Automatic and long cooks request the final food temperature as the probe prediction target when unused. The app checks status after a write, keeps an existing external prediction, and continues to use its own locked core and controller. Keep the probe connected after Stop until restoration is confirmed. If the page closed or the probe disconnected, reconnect the original thermometer and use **Restore probe** if offered. Check the Combustion app if verification fails.

An interrupted Bluetooth read gets one immediate retry on a connected link. After a disconnect, a six-second countdown runs before each automatic retry, including after repeated discovery failures. If automatic setup retries run out, tap **Retry this probe**. A fresh eight-sensor reading is required for control. Tip-only packets and repeated full sequences cannot extend the previous reading's lifetime. Inspect **distinct full samples** and **longest gap** in Calibration to evaluate the connection.

## Compare probe broadcasts and direct reads

[Open Bluetooth diagnostics](https://darkcorners.dev/sous-speed/?diagnostics=1) in Calibration. On Android Chrome the experimental Web Platform features flag may be needed for `watchAdvertisements()`. Close other probe apps, keep this page visible, tap **Compare for 60 seconds** and choose the thermometer itself. Test beside the phone in air first. Repeat in the intended position. The Nano can stay disconnected. [Try a simulated report](https://darkcorners.dev/sous-speed/?mock=1&diagnostics=1) to see the controls.

The test observes the existing GATT reads and watches manufacturer data from the selected probe only. It never uses broadcasts for control or credited time. The two columns show T1, including in Instant Read mode. A broadcast has no measurement sequence. One measurement can appear in many packets, and Chrome may filter them. Counts represent browser deliveries, not all radio transmissions. Direct read latency is measured on the phone. The report flags reads that timed out while decoded broadcasts were still arriving. If the probe connection has already switched to notifications, disconnect and start the comparison from the picker for a fresh direct-read attempt.

Start the comparison before connecting to include timings for opening the link, finding the service, locating the status channel and getting the first temperature. A failed setup step is marked in the summary. If Chrome reports a transient connection or discovery failure after you select a probe, the app retries once automatically. **Retry this probe** reuses the selected device without another picker. If you picked the wrong device, use **Connect probe** to choose again. An unchanged first status after reconnect is excluded until the probe sends a different sample.

The latest comparison stays in this browser. **Copy summary** copies the short result for chat. **Share report** opens the device share sheet with the event trace where supported, or with summary text. **Save** downloads the text file. Only the comparison report omits probe serial numbers and device IDs. Existing raw logs, session CSVs and hardware reports have separate share buttons. Review them before sharing. Avoid leaving an active cook to share a file.

## Plain-water test

1. Close the Anova app. Connect each device separately. If discovery fails, expand Bluetooth diagnostics and enable all devices. Pick the probe itself. If the initial status read times out, the app reconnects for a longer read and then tries notifications on a fresh connection. To bypass both direct reads for one connection, check **Use notifications only** in Bluetooth diagnostics before selecting the probe. Keep the phone close to the probe until a temperature appears.
2. A missing sensor, unit or setpoint readback gets one retry after five seconds if Bluetooth acknowledged the request. The original ten-second deadline still applies. Open Calibration. Compare the Nano display and confirm the reading. Verify that your probe generation supports the intended immersion. Use normal mode and follow the placement prompts. Ice and warm checks require five consecutive readings within 1°C of zero and of the bath respectively. These are screening tolerances, not accuracy certifications.
3. Measure a minute of signal at depth. A 60-minute dual-device test runs concurrently in the foreground. Keep the phone awake. Lost connections, stale data or leaving the foreground reset an unfinished interval. The simulated guide shortens the two intervals to 6 and 30 seconds.
4. With plain water in the pot, confirm each heating sequence separately. The guided setpoint test verifies motor samples around changes from 140 to 138.2 and back to 140°F (60 → 59 → 60°C). The timer test sets one minute. A zero-minute reading can still leave seconds on the clock. The guide checks for an expiry event or a stopped motor near the end of the minute and requests Stop if the result remains inconclusive. The ramp test uses an uncovered, unsleeved bath at 140°F (60°C) and makes 20 downward changes of 0.2°F at 30-second intervals, rounded down to the native unit. All three tests request Stop. Stay nearby, verify physical behavior and use the Nano controls if anything disagrees. The app cannot detect a brief interruption between motor samples.
5. At the last step, start a plain-water run at 140°F (60°C), save the current reading, close the tab, observe and stop the cooker manually. Reopen the page to record the outcome. Reconnect the same pair. The downloaded report includes timestamped results, sampled Bluetooth packets and optional notes. Use Bluetooth diagnostics before closing for the full in-memory trace. Previous manual checkboxes do not unlock the new guide.

The °F/°C switch controls both instruments and remembers your preference. CSV temperatures stay in Celsius. The guide resumes locally. For a step you already completed on the same pair, connect both devices with the motor idle, tap **Already done · Skip**, and enter the prior observation. This counts toward completion and is marked as manual in the report.

## Food and speed settings

In Cook, choose beef or chicken, then pick a cut and center doneness. Custom focuses the Cook target. Changing a selection edits the plan locally. The speed slider changes the bath ceiling and the planner’s modeled peak goal at ¼ inch while keeping the center target fixed. A calibrated bath can limit the effective ceiling. For the tuned fan steak, the original slider setting is +12°F and its upper bath limit remains target +12°F.

[Try the speed slider with the measured fan-off example](https://darkcorners.dev/sous-speed/?mock=1&preview=1). The preview simulates one piece starting at 40°F in a preheated bath. Thickness defaults to 1½ inches when blank. It reports time to within 1°F and time to the exact target separately. The cross-section shows each depth’s highest temperature over four hours, which can occur at different times. A simulated fallback is shown if the controller ends boost early.

For a fan comparison save both calibrations with the same container, volume, lid and sleeve settings. Without a matching fan-on curve, the preview assumes an extra 100 W of heat removal, equivalent to about 0.26°F/min in 10 L. This is a hypothetical cooling effect, unrelated to the fan's electrical rating. Preview calculations run locally and never change the controller.

Beef presets are culinary preferences informed by [Anova’s steak guide](https://anovaculinary.com/pages/sous-vide-steak). Verify internal temperatures independently. [USDA guidance](https://www.foodsafety.gov/food-safety-charts/safe-minimum-internal-temperatures) specifies 145°F plus three minutes of rest for whole beef steaks and 165°F for poultry. Hold describes the bath. The app does not verify pasteurization. Validate predictions on beef before using poultry.

## Feedback workflow

1. Open Calibration → Pot cooldown with an idle, verified Nano. No probe or completed hardware checklist is needed for this water-only test. Check the volume and accessories. Leave the name blank to generate one. After confirmation the app heats to 145°F, lowers to 120°F automatically within half a degree of the heating target, measures through 125°F, saves the curve and requests Stop. Stay nearby with the tab visible and verify that the motor stops. Use a new calibration whenever container, volume, fan, lid or sleeve changes. Old scalar rates cannot substitute for the new curve. Calibration uses the Nano alone.
2. Cook is automatic only. Complete the hardware checks in Calibration and select the measured pot. For a fan-off setup use Custom. Choose the cut, target and speed setting. Place the probe through the thickest part at 25–35° from flat. Start with the Nano idle and both devices connected.
3. Tap **Start automatic** and confirm the setpoints. Keep the page visible. The Nano and probe readings appear at the top of Manual and Cook. The schematic shows [T1–T7 along the steel shaft](https://www.nakedwhiz.com/productreviews/combustion/combustion1.htm) and [T8 in the handle](https://combustion.inc/pages/apps). Spacing is illustrative. Blue marks the coldest eligible sensor. During preheat, tap the sensor positioned at the center of the meat if the suggestion looks wrong. A cold air pocket can mislead the automatic selection. Wait for the bath to settle, add the food and tap **Food added · Lock T…**. The green ring marks the locked core. If that sensor drops out, the app waits for it and pauses after 30 seconds without a valid reading. End the cook to change channels. The app adjusts the Nano setpoint during tracking. Manual remains available separately. Existing session logs are retained.
4. Use Stop and verify the physical cooker. Do not rely on timers, Bluetooth or browser alarms to stop heating. No pasteurization claim is made. Keep only one controller tab open. Logs and checklist state live in browser storage. Export before clearing browser data.

Run `npm run benchmark` for [normal performance](results/steak/performance.csv), the [temperature trace](results/steak/trace.csv) and [sensitivity tests](results/steak/sensitivity.csv). Run `npm run faults` independently for [fault injection](results/steak/faults.csv). The wider 55°C regression checks are `npm run sweep` for clean cases and `npm run stress` for perturbed cases. The interactive simulation uses faster synthetic devices for exercising controls. Run `npm run replay -- path/to/session.csv` to fit a recorded reference cook. Section 15 of DESIGN.md explains the limits and simulation results.

Record results in [the milestone checklist](DESIGN.md#10-milestones). Include firmware versions and raw frames for unexpected behavior. The implementation uses [the pinned Nano protobuf](https://github.com/anova-culinary/developer-project-nano/blob/2e91249/nano.proto), which differs from Anova's online command table. Do not try alternate write IDs on an unverified cooker.

### Measured 10 L bath with the fan off

[Compare simulated steak runs on a phone](https://darkcorners.dev/sous-speed/?mock=1&bath=1). The simulation runs in a worker and starts at insertion into preheated water. The accelerated Bluetooth demo is separate.

- `npm run fit-bath -- "path/to/session.csv"` reads a local 10 L calibration export and prints aggregate coefficients and replay errors. The raw recording stays local. The measured baseline already has the fan off. A loss scale of 0.5 simulates half of that cooling while the controller still expects the full rate. No fan-on curve was measured. The app estimates 0.5642°F/min near 130°F from eight blocks. A separate integrated fit for the water model uses 0.5489 + 0.02226 × (bath °F − 130) °F/min. The fit excludes the first 30 seconds after the setpoint drop. On the same cooldown, RMS bath error fell from 2.81°F to 0.09°F. This measures fit quality on one run. The inferred 862 W is an effective model parameter sensitive to fill volume, sensor timing and vessel heat capacity. A 750 W comparison is in the results.
- `npm run measured` regenerates [the comparison](results/steak/measured.csv) from the rounded coefficients in `src/sim/measuredBath.ts`. The original synthetic benchmark remains available via `npm run benchmark`. The measured scenario assumes a 1.5-inch slab, 40°F start, 130°F target, 10 L, +12°F requested boost and a Fahrenheit Nano. Probe positions, noise, food and heater response are simulated. The thermal diffusivity for the reference is 0.13 mm²/s.
- The current settings use 15 minutes of calibrated cooling for the initial boost cap and 70% of that rate for descent. They reached 130°F in 63.9 minutes with a late estimator warning. The experimental simulation uses 21 minutes and 90%. Its 27 probe and noise cases met the time and peak goals at nominal cooling. These are variations of one model. Separate stress cases include an overshoot of 1.59°F at half cooling, a 68.65-minute arrival at 0.11 mm²/s, and a 52.38-minute arrival at 0.15 mm²/s. The steak simulation locks the channel nearest the modeled center based on the simulated probe placement. Experimental settings stay out of live cooks.
