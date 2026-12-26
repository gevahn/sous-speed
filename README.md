# Sous Speed

[Open Sous Speed](https://darkcorners.dev/sous-speed/) in Android Chrome or [try the separate simulation](https://darkcorners.dev/sous-speed/?mock=1).

Experimental Anova Nano controller with a Combustion Predictive Thermometer. Hardware has not been validated. Use plain water first and stay with the equipment. A dropped connection, background tab or dead phone can leave the heater running at its last setpoint. Stop at the cooker if in doubt.

## Fan-cooled steak preset

Under Cook, choose **1½-inch steak · 10 L with fan**. This starts in Shadow. It sets 130°F, a 1½-inch thickness hint and up to 12°F of headroom. It expects one steak starting near 40°F and an open, unsleeved 10 L tub with a continuously running fan. Keep the fan and cord clear of water. Calibrate that exact setup first. A different fan or water level changes the expected time. The preset uses the planner with a slower ramp and requires its own successful shadow run and review before automatic operation. Changing profiles does not send a command.

The [simulation notes](DESIGN.md#16-fan-cooled-steak-benchmark) distinguish actual center arrival from the dashboard ETA, which estimates time to within 1°F. The interactive demo uses accelerated synthetic readings. It is not the timed thermal benchmark.

## Run

Use Node 20.18 or 22 and Chrome. Run `npm ci`, then `npm run dev`. Open the localhost URL and choose **Try simulation**. The demo uses synthetic measurements and a countdown. It does not predict actual cooking times or firmware timer behavior.

Run `npm test`, `npm run build` and `npx playwright test`. The production build in dist includes an offline cache. Use HTTPS or GitHub Pages with GitHub Actions as its deployment source. The workflow publishes pushes to the default branch. For Android Chrome over USB, use Chrome DevTools port forwarding to forward port 5173 to localhost:5173 and open http://localhost:5173 on the phone.

## Plain-water test

1. Close the Anova app. Connect each device separately. If discovery fails, expand Bluetooth diagnostics and enable all devices. Pick the probe itself. If the initial status read times out, the app reconnects for a longer read and then tries notifications on a fresh connection. To bypass both direct reads for one connection, check **Use notifications only** in Bluetooth diagnostics before selecting the probe. Keep the phone close to the probe until a temperature appears.
2. A missing sensor, unit or setpoint readback gets one retry after five seconds if Bluetooth acknowledged the request. The original ten-second deadline still applies. Open Calibration. Compare the Nano display and confirm the reading. Verify that your probe generation supports the intended immersion. Use normal mode and follow the placement prompts. Ice and warm checks require five consecutive readings within 1°C of zero and of the bath respectively. These are screening tolerances, not accuracy certifications.
3. Measure a minute of signal at depth. A 60-minute dual-device test runs concurrently in the foreground. Keep the phone awake. Lost connections, stale data or leaving the foreground reset an unfinished interval. The simulated guide shortens the two intervals to 6 and 30 seconds.
4. With plain water in the pot, confirm each heating sequence separately. The guided setpoint test verifies motor samples around changes from 140 to 138.2 and back to 140°F (60 → 59 → 60°C). The timer test sets one minute. A zero-minute reading can still leave seconds on the clock. The guide checks for an expiry event or a stopped motor near the end of the minute and requests Stop if the result remains inconclusive. The ramp test uses an uncovered, unsleeved bath at 140°F (60°C) and makes 20 downward changes of 0.2°F at 30-second intervals, rounded down to the native unit. All three tests request Stop. Stay nearby, verify physical behavior and use the Nano controls if anything disagrees. The app cannot detect a brief interruption between motor samples.
5. At the last step, start a plain-water run at 140°F (60°C), save the current reading, close the tab, observe and stop the cooker manually. Reopen the page to record the outcome. Reconnect the same pair. The downloaded report includes timestamped results, sampled Bluetooth packets and optional notes. Use Bluetooth diagnostics before closing for the full in-memory trace. Previous manual checkboxes do not unlock the new guide.

The °F/°C switch controls both instruments and remembers your preference. CSV temperatures stay in Celsius. The guide resumes locally. For a step you already completed on the same pair, connect both devices with the motor idle, tap **Already done · Skip**, and enter the prior observation. This counts toward completion and is marked as manual in the report.

## Food and speed settings

In Cook, choose beef or chicken, then pick a cut and center doneness. Custom focuses the manual target. Changing a selection edits the plan locally. The speed slider changes the bath ceiling and the planner’s modeled peak goal at ¼ inch while keeping the center target fixed. A calibrated bath can limit the effective ceiling. For the tuned fan steak, the original slider setting is +12°F and its upper bath limit remains target +12°F. Constant reference bypasses boost.

Beef presets are culinary preferences informed by [Anova’s steak guide](https://anovaculinary.com/pages/sous-vide-steak). Verify internal temperatures independently. [USDA guidance](https://www.foodsafety.gov/food-safety-charts/safe-minimum-internal-temperatures) specifies 145°F plus three minutes of rest for whole beef steaks and 165°F for poultry. Hold describes the bath. The app does not verify pasteurization. Validate predictions on beef before using poultry.

## Feedback workflow

1. Open Calibration → Pot cooldown with an idle, verified Nano. No probe or completed hardware checklist is needed for this water-only test. Check the volume and accessories. Leave the name blank to generate one. After confirmation the app heats to 145°F, lowers to 120°F automatically within half a degree of the heating target, measures through 125°F, saves the curve and requests Stop. Stay nearby with the tab visible and verify that the motor stops. Use a new calibration whenever container, volume, fan, lid or sleeve changes. Old scalar rates cannot substitute for the new curve. Calibration uses the Nano alone.
2. Under Cook, choose a setup, final target and speed/evenness setting. Thickness is optional. Place the probe through the thickest part at 25–35° from flat. Use Constant reference to log a manually controlled steady bath. Shadow mode suggests setpoints. Use the physical Nano controls. With a valid inserted probe and the bath ready, confirm food added. Track through Hold for at least two minutes. End shadow and stop the Nano separately.
3. Compare the CSV under Logs to [the simulated results](sweep.csv). Shadow and Automatic use the predictive planner. Baseline shadow lets you compare the ramp-limited baseline without sending writes. Mark the review in Calibration only after an ordinary Shadow run tracked at least two minutes, reached Hold without a model warning and agreed with the observed response. Automatic mode requires these steps plus explicit confirmation. Use a supervised water test first. Automatic mode requires a normal, inserted probe even during preheating. An invalid or missing signal can prevent a test.
4. Use Stop and verify the physical cooker. Do not rely on timers, Bluetooth or browser alarms to stop heating. No pasteurization claim is made. Keep only one controller tab open. Logs and checklist state live in browser storage. Export before clearing browser data.

Run `npm run benchmark` for [normal performance](results/steak/performance.csv), the [temperature trace](results/steak/trace.csv) and [sensitivity tests](results/steak/sensitivity.csv). Run `npm run faults` independently for [fault injection](results/steak/faults.csv). The wider 55°C regression checks are `npm run sweep` for clean cases and `npm run stress` for perturbed cases. The interactive simulation uses faster synthetic devices for exercising controls. Run `npm run replay -- path/to/session.csv` to fit a recorded reference cook. Section 15 of DESIGN.md explains the limits and simulation results.

Record results in [the milestone checklist](DESIGN.md#10-milestones). Include firmware versions and raw frames for unexpected behavior. The implementation uses [the pinned Nano protobuf](https://github.com/anova-culinary/developer-project-nano/blob/2e91249/nano.proto), which differs from Anova's online command table. Do not try alternate write IDs on an unverified cooker.
