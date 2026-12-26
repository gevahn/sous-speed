# Sous Speed

Manual bench test for Anova Nano and Combustion Predictive Thermometer. Use plain water only and stay with the equipment. No automatic temperature adjustment. A dropped connection, background tab or dead phone can leave the heater running at its last setpoint. Stop at the cooker if in doubt.

## Run

Use Node 20.18 or 22 and Chrome. Run `npm ci`, then `npm run dev`. Open the localhost URL and choose **Try simulation**. The demo uses synthetic measurements and a countdown. It does not predict actual cooking times or firmware timer behavior.

Run `npm test`, `npm run build` and `npx playwright test`. The production build in dist includes an offline cache. Use HTTPS or GitHub Pages with GitHub Actions as its deployment source. The workflow publishes pushes to the default branch. For Android Chrome over USB, use Chrome DevTools port forwarding to forward port 5173 to localhost:5173 and open http://localhost:5173 on the phone.

## Plain-water test

1. Close the Anova app. Connect each device separately. If discovery fails, expand Bluetooth diagnostics and enable all devices. Pick the probe itself.
2. Compare water temperature, native unit and setpoint against the Nano display before writing. Check the probe in ice water and warm water within its manufacturer's immersion limits. The dashboard shows the selected sensor in normal mode even if insertion is undetected.
3. Start a supervised water test. Check the physical display after every action. Apply lower and higher setpoints while running and note whether the motor stops. The target rounds down to the cooker's tenth of a degree. Maximum 180°F. Stop if displays disagree.
4. Test the timer separately. Record what happens at expiry. Check both connections for 60 minutes and note the longest probe gap with the sealed bag at depth. Confirm your probe generation's immersion limits first.
5. Save diagnostics **before** testing page closure. The log is in memory only and retains 30,000 entries. Note whether ASYNC packets arrived. Remain at the physical controls while testing page closure. Record behavior and stop the cooker manually. Reconnecting reads settings without restoring a cook.

Record results in [the milestone checklist](DESIGN.md#10-milestones). Include firmware versions and raw frames for unexpected behavior. The implementation uses [the pinned Nano protobuf](https://github.com/anova-culinary/developer-project-nano/blob/2e91249/nano.proto), which differs from Anova's online command table. Do not try alternate write IDs on an unverified cooker.
