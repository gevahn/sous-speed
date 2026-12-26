# Sous Speed

[Open Sous Speed](https://darkcorners.dev/sous-speed/) in Android Chrome or [try the separate simulation](https://darkcorners.dev/sous-speed/?mock=1).

Experimental Anova Nano controller with a Combustion Predictive Thermometer. Hardware has not been validated. Use plain water first and stay with the equipment. A dropped connection, background tab or dead phone can leave the heater running at its last setpoint. Stop at the cooker if in doubt.

## Run

Use Node 20.18 or 22 and Chrome. Run `npm ci`, then `npm run dev`. Open the localhost URL and choose **Try simulation**. The demo uses synthetic measurements and a countdown. It does not predict actual cooking times or firmware timer behavior.

Run `npm test`, `npm run build` and `npx playwright test`. The production build in dist includes an offline cache. Use HTTPS or GitHub Pages with GitHub Actions as its deployment source. The workflow publishes pushes to the default branch. For Android Chrome over USB, use Chrome DevTools port forwarding to forward port 5173 to localhost:5173 and open http://localhost:5173 on the phone.

## Plain-water test

1. Close the Anova app. Connect each device separately. If discovery fails, expand Bluetooth diagnostics and enable all devices. Pick the probe itself.
2. Compare water temperature, native unit and setpoint against the Nano display before writing. Check the probe in ice water and warm water within its manufacturer's immersion limits. The dashboard shows the selected sensor in normal mode even if insertion is undetected.
3. Start a supervised water test. Check the physical display after every action. Apply lower and higher setpoints while running and note whether the motor stops. The target rounds down to the cooker's tenth of a degree. Maximum 180°F. Stop if displays disagree.
4. Test the timer separately. Record what happens at expiry. Check both connections for 60 minutes and note the longest probe gap with the sealed bag at depth. Confirm your probe generation's immersion limits first.
5. Save diagnostics **before** testing page closure. The log is in memory only and retains 30,000 entries. Note whether ASYNC packets arrived. Remain at the physical controls while testing page closure. Record behavior and stop the cooker manually. Manual mode reconnects without writing settings. After an interrupted automatic session, reconnecting to the original device attempts to write the final target. It never restarts the motor automatically.

## Feedback workflow

1. Record the checks and notes under Calibration. Heat plain water to 145°F, then tap Lower to measure the descent toward 130°F. The pot name stores the fitted rate locally. Repeat for changes to water level, lid or pot. Calibration uses the Nano alone.
2. Under Cook, choose a pot, boost, volume and final target. Shadow mode suggests setpoints. Use the physical Nano controls. With a valid inserted probe and the bath ready, confirm food added. Track through Hold for at least two minutes. End shadow and stop the Nano separately.
3. Compare the CSV under Logs to [the simulated results](sweep.csv). Mark the review in Calibration only if the response is consistent. Automatic mode requires these steps plus explicit confirmation. Use a supervised water test first. Automatic mode requires a normal, inserted probe even during preheating. An invalid or missing signal can prevent a test.
4. Use Stop and verify the physical cooker. Do not rely on timers, Bluetooth or browser alarms to stop heating. No pasteurization claim is made. Keep only one controller tab open. Logs and checklist state live in browser storage. Export before clearing browser data.

Run `npm run sweep` to regenerate the model comparisons. The interactive simulation uses faster synthetic devices for exercising controls.

Record results in [the milestone checklist](DESIGN.md#10-milestones). Include firmware versions and raw frames for unexpected behavior. The implementation uses [the pinned Nano protobuf](https://github.com/anova-culinary/developer-project-nano/blob/2e91249/nano.proto), which differs from Anova's online command table. Do not try alternate write IDs on an unverified cooker.
