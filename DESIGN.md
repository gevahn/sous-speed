# Sous Speed: design doc

A local web app that cooks sous vide faster by running the bath hot while the food's core is cold, then bringing the bath down to the target temperature as the core arrives.

**Audience:** the coding agent that will build this, and the owner who will run the hardware tests.

**Status:** revision 2, 25 December 2026. The prototype is available for supervised testing on GitHub Pages. The wire formats below come from published sources. No results from the owner's hardware are included yet. Section 14 preserves revision 1 results. Section 15 records revision 2 implementation and simulation findings. See [Unverified assumptions](#12-unverified-assumptions).

## Changes in revision 2

For an agent that already built from revision 1. Protocol sections 4 and 5 are unchanged, except for the added prediction fields.

- **New cooling approach:** the rig cools constantly and the heater works against it, so the bath can be steered both ways.
- **New controller:** an Estimator and a Planner replace the proportional taper, which is now only a baseline for comparison.
- **Angled probe:** record all eight channels and use interior sensors for the core and model. Thickness is optional.
- **Speed/evenness slider** replaces the boost setting. The default cap drops from target + 15°F to target + 10°F.
- **Corrected cooling estimate:** about 0.5°F/min for an open tub, not 1°F/min.
- **New rules** S11 and S12, a ramp test in M1, and updated assumptions.

Revision 1 control is retained for historical comparisons only. The current automatic mode uses the revision 2 baseline selected in section 15. Physical M1 and M3 verification remains pending.

## 1. Summary

- Static web page on GitHub Pages, opened in Chrome on an Android phone sitting next to the pot.
- The page connects over Web Bluetooth to two devices at once:
  - **Cooker:** Anova Precision Cooker Nano 2.0, model AN400-US00, 750 W, Bluetooth only.
  - **Probe:** Combustion Predictive Thermometer, sealed in the bag with the food.
- No server, account, cloud or home-automation platform. After the first load it works offline.
- The cooker keeps running its own temperature loop. The app only changes its setpoint.

### Rules for the building agent

1. Follow the milestones in order. M1 and M3 end at a hardware gate that only the owner can pass. Stop there and ask for results.
2. Never say something works on real hardware unless the owner has reported it.
3. The safety rules in section 7 are requirements, not suggestions. Do not relax them to make a test pass.
4. If a device behaves differently from this doc, trust the device. Record the raw bytes and update this doc.

## 2. Goals and non-goals

**Goals**

- Get the core to target faster than a constant-temperature bath does.
- Keep core overshoot to 1°F or less above target.
- Fail towards the target temperature, never towards the hot one.
- Be usable one-handed in a kitchen: connect, set a target, start.

**Non-goals for v1**

- Native Android app, iPhone support, or running with the screen off.
- Other cookers, or more than one probe.
- App-controlled cooling hardware. A fan may run constantly, and the app may ask the user to add ice.
- Irregular roasts, or any food where the probe can't reach the coldest point.
- Declaring food safe or pasteurized. The app must not show "safe" or "pasteurized".

## 3. Architecture

```
 Combustion probe --read/notify--> ProbeClient --+
                                            +--> Session --> UI, log
 Anova Nano <--write/notify--> NanoClient --+       |
        ^                                           v
        +---------- setpoint ---------------- Estimator + Planner
```

| Module | Responsibility |
| --- | --- |
| `protocol/cobs`, `protocol/nano`, `protocol/probe` | Pure byte encoding and decoding. No Bluetooth or DOM. |
| `ble/NanoClient`, `ble/ProbeClient` | Connections, reassembly, command queue, reconnects. |
| `control/Estimator` | Pure. Fits the food model to the readings. |
| `control/Planner` | Pure. Chooses the bath trajectory and next setpoint. |
| `control/Supervisor` | Safety rules from section 7. The only module allowed to send a setpoint. |
| `sim/` | Thermal model and fake devices, used by tests and by `?mock=1`. |
| `session/` | Cook state, logging, storage and CSV export. |
| `ui/` | Screens. |

**Stack:** TypeScript in strict mode, Vite and Vitest, with no UI framework unless there is a clear need. Keep runtime dependencies at or near zero. Hand-write the small protobuf subset instead of adding a protobuf library.

**Units:** Celsius internally. Show °F by default, with a °C option. Convert to the cooker's unit only inside `NanoClient`.

## 4. Anova Nano protocol

### GATT

| Item | UUID | Use |
| --- | --- | --- |
| Service | `0e140000-0af1-4582-a242-773e63054c68` | Filter for `requestDevice` |
| TX | `0e140001-0af1-4582-a242-773e63054c68` | Write commands |
| RX | `0e140002-0af1-4582-a242-773e63054c68` | Notify: command responses |
| ASYNC | `0e140003-0af1-4582-a242-773e63054c68` | Notify: status updates |

Subscribe to RX and ASYNC before sending any command. The Nano accepts **one connection at a time**, so the Anova app must be fully closed.

### Framing

1. Raw message: `[domain][message type][protobuf payload]`. The domain is always `0` (config).
2. COBS-encode it, then append a `0x00` terminator.
3. Write in chunks of 20 bytes or fewer, using write with response.

To receive, append notifications to a buffer until the `0x00` terminator, **strip the terminator**, then COBS-decode. Both reference clients also treat a chunk shorter than 20 bytes as the end of a message, so accept that too. Responses carry the same two-byte header. Check that the message type matches the command.

Send one command at a time through a queue, with a 10 s timeout. Clear stale response data before each command.

### Commands

| Name | Type | Payload |
| --- | --- | --- |
| `SET_TEMP_SETPOINT` | 3 | `IntegerValue` |
| `GET_TEMP_SETPOINT` | 4 | none; returns `IntegerValue` |
| `GET_SENSORS` | 5 | none; returns `SensorValueList` |
| `GET_TEMP_UNITS` | 7 | none; returns `IntegerValue`, 0 = °C, 1 = °F |
| `START_COOKING` | 10 | none |
| `STOP_COOKING` | 11 | none |
| `SET_COOKING_TIMER` | 16 | `IntegerValue`, minutes |
| `GET_COOKING_TIMER` | 18 | none; returns `IntegerValue` |
| `GET_FIRMWARE_INFO` | 26 | none |

**Setpoints are integers scaled by 10, in the cooker's current unit.** 65.5°C is `655` and 134.6°F is `1346`. Read the unit on every connect, and again whenever `UNITS_CHANGED` arrives. A unit mistake here is a safety bug.

The reference client's limits are 0 to 92°C, or 32 to 197°F.

### Messages

```proto
message IntegerValue { required int32 value = 1; }

message SensorValue {
  required int32 value = 1;
  required UnitType units = 2;
  required SensorType sensorType = 3;
}
message SensorValueList { repeated SensorValue values = 1; }

message SysAlertBitVector {
  required uint32 prevSetVector = 1;
  required uint32 currVector = 2;
}
message DeviceState {            // reported on ASYNC
  required SensorValue waterTemp = 1;
  required SysAlertBitVector alerts = 2;
}
```

- **UnitType:** 0 = 0.1°C, 1 = 0.1°F, 2 = motor speed, 3 = boolean, 4 = 0.01°C, 5 = 0.01°F, 6 = °C, 7 = °F. Always scale by the unit in the message.
- **SensorType:** 0 water, 1 heater, 2 triac, 3 unused, 4 internal, 5 water low, 6 water leak, 7 motor speed.
- **Alert bits:** 2 cooking started, 4 setpoint reached, 16 water leak, 32 water low, 64 motor stuck, 128 heater over temperature, 256 triac over temperature, 512 timer started, 1024 setpoint changed, 2048 units changed, 4096 reset, 8192 timer expired.

There is no documented "is cooking" field. One reference client infers it from motor speed plus start, stop and alert events. Do the same.

ASYNC frames may or may not carry the two-byte header, so the parser must handle both. Do not rely on them: one community library reports that the Nano never sends updates by itself. Poll `GET_SENSORS` every 5 s.

### Test vectors

| Case | Bytes (hex) |
| --- | --- |
| Set setpoint to raw `655` (65.5°C) | `01 05 03 08 8f 05 00` |
| Response to `GET_TEMP_UNITS`, value 0 (°C) | `01 03 07 08 01 00` |
| `SensorValue`: water, 55.2°C (before framing) | `08 a8 04 10 00 18 00` |
| `SensorValue`: motor speed 300 (before framing) | `08 ac 02 10 02 18 07` |

Also test COBS round trips with random data, blocks of 253, 254 and 255 non-zero bytes, truncated frames, and frames split at every possible position.

## 5. Combustion probe protocol

| Item | UUID |
| --- | --- |
| Probe Status service | `00000100-caab-3792-3d44-97ae51c1407a` |
| Probe Status characteristic (read, notify) | `00000101-caab-3792-3d44-97ae51c1407a` |

Combustion's vendor ID is `0x09C7`. Its Display and Booster may appear under the same vendor, so if the chosen device lacks the Probe Status service, ask the user to pick the probe itself.

### Status layout

Multi-byte values are little-endian. Accept any message of 30 bytes or more and ignore the tail. Its length varies with firmware.

| Bytes | Field |
| --- | --- |
| 0-3, 4-7 | Oldest and newest log sequence numbers |
| 8-20 | Eight 13-bit raw temperatures |
| 21 | Bits 0-1: mode (0 normal, 1 instant read, 3 error). Bits 2-4: color. Bits 5-7: ID |
| 22 | Bit 0: low battery. Bits 1-3: core sensor. Bits 4-5: surface sensor. Bits 6-7: ambient sensor |
| 23-29 | Prediction status. Its lowest 4 bits are the state, where 0 = probe not inserted |

Bit 0 is the least significant bit.

**Prediction status:** read bytes 23-29 as one 56-bit little-endian integer.

| Bits | Field |
| --- | --- |
| 0-3 | State: 0 not inserted, 1 inserted, 2 warming, 3 predicting, 4 done |
| 4-5 | Mode |
| 6-7 | Type |
| 8-17 | Prediction setpoint, 0.1°C |
| 18-27 | Core at heat start, 0.1°C |
| 28-44 | Seconds remaining |
| 45-55 | Estimated core: `raw * 0.1 - 20` °C |

**Temperatures:** read bytes 8-20 as one 104-bit little-endian integer. Sensor `i` (T1 is 0) is `(n >> (13 * i)) & 0x1fff`, and °C = `raw * 0.05 - 20`. Use `BigInt`, or byte shifts.

**Virtual sensors:** core is T1 + value (0-5), surface is T4 + value, and ambient is T5 + value. Treat core values 6 and 7 as T1.

**Test vector** from Combustion's own test suite: `89 00 da 00 d7 0d 07 33 05 d5 18 74 1a` decodes to `-13.15, 67.2, 258.4, 160.55, 225.6, 114.5, 189.75, 22.3` °C.

Use only readings in **normal** mode. In instant-read mode, only the first sensor is valid. The probe's ambient sensor is inside the bag, so it is not the water temperature. Use the Nano for that.

### 5.1 Probe reliability experiments

**Prioritize connection establishment.** Setting a prediction target gave us eight sensor values on every successful read in one experiment. The command itself requires a working connection. It cannot rescue a failed first read.

These tests used one Combustion thermometer on firmware v2.4.1, an Intel Bluetooth adapter on Windows and Bleak. The metal shaft sat in tap water at roughly 20–21°C with the handle exposed. The test did not connect to the Nano. These are repeated attempts on one device. They do not estimate the success rate on Android or in a hot bath.

#### Where setup failed

Each run used the same 30 quick connection attempts followed by 10 attempts with a second uncached status read 5.5 seconds after a successful first read. The schedule varied Windows service discovery (default or fresh), the pause between attempts (0.75 or 3 seconds) and the delay before reading (0 or 0.8 seconds). Attempts included deliberate disconnects. A quick reconnect may reuse a link that Windows still holds open.

| Outcome | No prediction | 54.4°C prediction |
| --- | ---: | ---: |
| Setup failed before first read | 5 | 5 |
| Setup completed but first read failed | 6 | 9 |
| First read succeeded in either mode | 29/40 | 26/40 |
| First read included all eight sensors | 3/40 | 26/40 |
| Follow-up sequence advanced after successful first read | 7/7 | 6/6 |

The strongest clue came from pooling the 80 attempts by elapsed time until Bleak returned from connection and service discovery.

| Observed setup time | Attempts | First status received | First read failed |
| --- | ---: | ---: | ---: |
| 93–141 ms | 36 | 21 | 15 |
| 578–6406 ms | 34 | 34 | 0 |
| Setup never completed | 10 | — | — |

All 15 first-read failures reported a disconnect or a missing connection. All 36 fast returns used default Windows discovery. Waiting 0.8 seconds after a fast return still yielded six failures in 15 attempts. Session reuse or a disconnect still in progress could explain the pattern. The timing ranges are observations from this dataset. Do not reject a fast connection or hard-code a Windows threshold into the browser.

#### Windows HCI trace and browser recovery

In a separate 40-attempt run, 24 first reads succeeded, eight attempts failed during setup and eight failed on the first read. All eight first-read failures coincided with a host disconnect command within 2 ms of opening another session after a three-second pause. No new connection was requested during those eight attempts. The local controller reported reason `0x16`. Five read requests reached the controller during teardown. Three came too late to reach it. The trace does not establish the cause of all setup failures.

The Windows experiment that explicitly released the connection, waited six seconds and checked OS disconnection twice yielded 39/40 first reads. Signal strength and probe mode also differed. Web Bluetooth cannot confirm OS teardown, so the app uses a fixed six-second cooldown after each release, including repeated discovery failures. It retries a rejected network read once while GATT still reports connected. A timeout requires releasing the old connection before a new attempt. A successful fast setup remains usable. The app never rejects a link solely because of its setup time.

#### Next experiment on Android

1. Measure from device selection through connection, service lookup, status lookup, first valid packet and first new eight-sensor measurement. Record disconnect events, repeated sequences and mode separately. Exclude time spent in the picker.
2. Separate initial connections from recovery after a dropped link. Compare the current retry with a retry that waits for the prior operation to finish and the old session to close. Reuse the selected device. Keep a healthy link open and avoid overlapping GATT operations.
3. Count success within 10 and 30 seconds without another tap, median and 95th percentile time to first valid status, and how often the user must intervene. Track time to a fresh Normal sample separately. Run with the Nano connected as well as with the probe alone.
4. Keep existing control deadlines and pause behavior. A connected badge, a repeated sequence or a broadcast alone cannot establish that the controller has fresh core data.

#### Prediction target and sensor availability

In separate one-minute runs we polled status about every two seconds while listening for advertisements. A fresh full reading requires Normal mode and a new measurement sequence. Repeated reads of one sequence count once.

| Measurement | Before target | Target active | After clearing |
| --- | ---: | ---: | ---: |
| Full direct reads | 3/27 | 28/28 | 28/28 |
| Distinct full measurements | 3 | 12 | 12 |
| Longest gap between fresh full readings | 35.5 s | 7.8 s | 6.5 s |
| Advertisements received in 60 s | 38 | 9 | 3 |

The probe stayed in Normal mode for the minute after clearing. We cannot tell whether the target caused a persistent change or the probe independently detected insertion. Repeat from a confirmed Instant Read baseline before relying on this behavior. The 35.5-second gap shows how a healthy connection could cross a 30-second freshness limit. It does not establish the cause of any previous cook pause.

**Prediction integration.** The desktop test used [Combustion's Set Prediction command](https://github.com/combustion-inc/combustion-documentation/blob/main/probe_ble_specification.rst) over Nordic UART. The app requests this optional service when selecting the probe. It serializes commands with status reads, checks prediction readback and reports failures without overriding normal telemetry checks.

- On probe connection, check the two low bits of status byte 49. If the probe is in standby mode, request Always On with [Set Power Mode](https://github.com/combustion-inc/combustion-documentation/blob/main/probe_ble_specification.rst) (`0x09`, payload `01`). Verify by reading status again before bagging. Skip unknown or missing modes. Restore app-owned changes after Stop (`00`), following prediction cleanup. A power state change alone never counts as a fresh temperature.
- After establishing a usable link, read and preserve the original prediction mode and target. Leave a pre-existing user prediction alone. Configure prediction for automatic and long cooks or an explicit **Prepare probe** action. Pairing alone does not set a target.
- Subscribe to UART TX before writing command `0x05` to RX. Pack the target in tenths of °C in bits 0–9 and Time to Removal mode (`1`) in bits 10–11 of a little-endian word. The 130°F test used 544, giving payload `20 06` in hex.
- Check the success response and independently verify prediction mode and target in status bytes 23–29. Verify sensor mode separately in byte 21. The target persisted across reconnects. Read it back before considering another write.
- Continue using Sous Speed's locked core, freshness checks and estimator. The probe prediction does not control the Nano. Restore a setting only if the app changed it and it still matches the app's value. Verify restoration and surface any failure. In this test the initial and restored mode and target were both zero.

## 6. Control

### The physical setup

The Nano can add heat but cannot remove it. So the rig supplies a **constant cooling pull**, and the heater works against it. That gives control in both directions:

- Heater off: the bath falls at its maximum rate.
- Heater partly on: it falls more slowly, or holds.
- Heater full: it climbs.

The pull comes from an uncovered, unsleeved tub, plus an optional small fan blowing across the water. The fan simply runs. The app does not control it.

Hand estimates for the owner's 12 qt plastic tub with about 10 L of water, near 140°F:

| Setup | Loss | Fastest drop | Fastest climb |
| --- | --- | --- | --- |
| Lid and sleeve off | about 200 W | 0.5°F/min | 1.4°F/min |
| Same, with a fan | about 375 W (goal) | 1°F/min | 1°F/min |

- **Cooling weakens as the bath cools.** Expect roughly 30% less pull at 130°F than at 145°F.
- **Water loss:** about 200 mL per hour open, or 400 mL with a fan.
- **Fan safety:** keep the fan and its cord clear of the water, on a GFCI outlet.

### Two loops

- **Inner loop:** the Nano's own heater control. We don't touch it.
- **Outer loop:** ours. It estimates the food's state, plans a bath trajectory, and sends the Nano a moving setpoint.

`readings -> Estimator -> Planner -> Supervisor -> Nano`

### States

`IDLE -> PREHEAT -> BOOST -> RIDE_DOWN -> HOLD -> DONE`, plus `SAFE` (section 7) and `MANUAL`.

- **PREHEAT:** bath heads to its cap. Suggest starting with hot tap water. Prompt the user to add the food when it's ready.
- **BOOST:** bath sits at its cap.
- **RIDE_DOWN:** the setpoint falls along the planned ramp.
- **HOLD:** the setpoint equals target. Prompt for lid on and fan off. Never return to boost automatically.

### Estimator

Control is driven by measurement. The user does not have to enter a thickness, though it can be an optional hint.

**Probe placement:** insert it at about 25-35° from flat, with the tip slightly past the middle, so the sensors sit at different depths and span the coldest point.

**Model:** a 1-D slab heated from both faces, driven by the *measured* bath temperature since the food went in. Every 30 s, fit it to the sensors inside the meat by least squares, solving for:

- `tau`, how slowly this piece of food responds
- the mapping from sensors to depth (scale and center offset)
- the starting temperature, seeded from the reading before the food went in

**Output:** true center temperature, temperature at any depth, a fit-quality score, and an uncertainty for the center.

**Details to handle**

- Exclude sensors outside the meat. They read close to the bath or bag temperature.
- The probe is metal and conducts heat along its length, so the center may read warm, especially early. Include this in the simulator and check how much it matters.
- Sensor spacing is **not in the published spec**. Get it from Combustion or measure it, and keep it in one constant.
- Until the fit is good enough, treat the coldest in-meat sensor as the center and be conservative.
- The probe's own "surface" sensor is not the steak's top or bottom face. Don't treat it as one.

### Planner

Every 30 s, choose a bath trajectory with one free variable, `t_hold`:

1. Stay at the bath cap for `t_hold`.
2. Ramp down to target at `RAMP`.
3. Hold at target.

Simulate the fitted model forward along that path. Pick the largest `t_hold` (by bisection) for which both are true:

- **Core limit:** the center never peaks above target + 0.5°F, after allowing for the estimate's uncertainty.
- **Evenness limit:** the peak at the evenness depth stays within the user's limit.

Then carry out only the next step, and plan again. This answers "if I started down now, where would the core peak?" on every cycle.

**The ramp must be achievable.** Set `RAMP` to at most 80% of the measured cooling rate *at the target temperature*, where cooling is weakest. If the measured bath lags the ramp by more than 1°F, lower the rate and replan.

**Send small steps.** Move the setpoint 0.2-0.5°F at a time, so the Nano doesn't shut its heater off and then overcorrect.

**Optional dip:** once everything else works, the plan may let the bath go up to 3°F below target for up to 10 minutes, to catch a core that is about to overshoot. Off by default.

| Parameter | Starting value | Notes |
| --- | --- | --- |
| Bath cap | target + 10°F | Set by the speed/evenness slider |
| `RAMP` | 80% of measured cooling at target | About 0.3°F/min without a fan |
| Setpoint step | 0.2-0.5°F | At most one write per 10 s; safety writes are exempt |
| Replan interval | 30 s | |
| Dip | Off | Up to 3°F for 10 min |

These are design estimates. See section 15 for simulation results.

### Speed versus evenness

One slider controls how far past target the outer layers may go. For a 130°F target:

| Setting | Bath cap |
| --- | --- |
| Most even | about 138°F |
| Default | about 140°F |
| Fastest | about 148°F |

- **Limit each layer's peak, not its final temperature.** Temperatures even out during the hold, but doneness does not reverse.
- **Judge evenness at a depth**, 1/4 in by default. Searing overcooks the outermost few millimeters anyway, so ignore anything shallower.
- The surface follows the bath closely, so the bath cap nearly caps the surface too.

### Time estimate

For a steady bath, after the early lag has passed:

`time = tau * ln((bath - core) / (bath - goal))`

Use it for the display and as a check on the simulator. With `tau` = 22 min, roughly right for a 1.5 in steak, and a core at 100°F:

| Bath | Goal | Time |
| --- | --- | --- |
| 145°F | 130°F | about 24 min |
| 130°F | 129°F | about 75 min |

It is not valid while the bath is changing. Step the full model then.

### Using the probe's own prediction

The prediction algorithm runs inside the probe and is not published. We get only its outputs, so it **cannot answer "what if" questions and must not drive the loop**. Its countdown probably assumes current conditions continue, which our loop violates.

Use its estimated core as a cross-check. If it differs from our center by more than 1.5°F for 2 minutes, warn the user, check the probe angle, and stop boosting.

The probe can also track bacterial reduction from time and temperature. That could replace fixed pasteurization timers in a later version. It is out of scope for v1.

### Where this doesn't work

One probe sees one line through the food.

- **Thicker spots lag.** The hold fixes them, since a bath at target can't overshoot them.
- **Thinner spots race ahead.** Nothing undoes this. They can reach the full bath cap.

The app's guidance should say: probe the **thickest** part, and choose a cap you'd accept at the **thinnest** part. Tie roasts into an even cylinder. If the probe can't reach the coldest point, use a normal constant-temperature cook. Don't stack steaks so they touch, because two act like one of double thickness and take about four times as long.

**Best fits:** steaks, chops, chicken breasts and fish.

### Simulator

- **Food:** 1-D slab. Start from diffusivity 1.3e-7 m²/s, conductivity 0.45 W/m·K, surface coefficient 300 W/m²·K.
- **Bath:** well mixed, 10 L, 750 W heater. Loss of 200-450 W at 140°F, falling as the bath cools. Include the heat drawn by cold food.
- **Nano's inner loop:** model it as unknown. Try a well-behaved controller, one that cuts the heater at each step down, and one that overcorrects.
- **Probe:** eight sensors on an angled line, with noise, metal conduction, wrong angle, tip short of center, and dropouts of 5 to 120 s.

Sweep thickness (1, 1.5 and 2 in), starting temperature (fridge and room), bath volume (6-12 L), cooling loss, bath cap (8-18°F) and food load (1 or 2 steaks).

Report time to reach target - 1°F, peak core, and peak at 1/4 in, compared against:

- a constant-temperature bath
- a **simple baseline:** `setpoint = target + clamp(GAIN * (target - corePred), 0, BOOST)`, where `corePred` projects the core 5 minutes ahead from its recent slope

If the simple baseline performs about as well as the Planner, ship the baseline.

### Cooldown calibration

A guided screen heats plain water to about 145°F, sets the cooker to 120°F, and logs the fall to 125°F. It then fits cooling rate against bath temperature.

Save the result per named setup: container, water level, lid, sleeve and fan. Any change to these invalidates it. With no calibration, assume 0.3°F/min.

**Ice** is the fallback when the bath can't fall fast enough. About 1 lb drops 8-10 L by roughly 12-15°F and adds about 450 mL. Show an approximate amount, and stay safe if the user ignores it.

## 7. Safety requirements

The Supervisor enforces these regardless of what the Planner asks for.

| # | Condition | Required behavior |
| --- | --- | --- |
| S1 | Any setpoint | Never above the user's bath cap, target + 25°F, or 180°F, whichever is lowest. Never more than 3°F below target during automatic control |
| S2 | No valid probe reading for 30 s while above target | Set the setpoint to target, enter SAFE, sound the alarm |
| S3 | Cooker disconnected | Alarm at once, retry, and on reconnect write a safe setpoint first. Tell the user the bath may still be hot and to use the cooker's own controls |
| S4 | Page hidden during BOOST or RIDE_DOWN | Try to set the setpoint to target immediately. Resume only when the user confirms |
| S5 | Setpoint written | Read it back. After two mismatches, enter SAFE |
| S6 | Setpoint changed on the cooker itself | Pause control and ask, except for an in-band adjustment during a long cook (see below). |
| S7 | Water low, water leak, motor stuck or over temperature | Send stop, then alarm |
| S8 | Implausible reading: core jumps more than 5°F between readings, or probe reports not inserted | Reject isolated jumps. Reacquire after three consistent normal inserted samples spanning at least four seconds. Apply S2 after 30 s without valid data |
| S9 | BOOST lasts longer than a limit (default 90 min) | Set the setpoint to target and alert |
| S10 | Unit unknown, or changed during a cook | Send no setpoint until the unit is re-read |
| S11 | Poor model fit, or center estimate too uncertain, for 2 min during BOOST | Stop boosting, set the setpoint to target and tell the user |
| S12 | Long cook, or an estimated water loss over 500 mL | Remind the user to check the water level, and to use the lid if holding |

**Known gap:** if the phone dies or leaves range while the bath is hot, the cooker will probably hold its last setpoint. The app cannot fix that. The cap limits the damage, and M1 checks whether the cooker's timer could act as a backstop.

**Food safety text in the app:** reaching a core temperature is not the same as pasteurizing, which also needs time at temperature. Show this for poultry, ground meat and any target below 130°F, and link to official USDA guidance.

## 8. Web platform constraints

- Web Bluetooth needs HTTPS or `localhost`, and `requestDevice()` needs a tap. Use a separate button for each device.
- Filter the Nano by its service UUID. Filter the probe by manufacturer ID `0x09C7` and list its service in `optionalServices`. Offer an "All devices" fallback.
- After a disconnect, service and characteristic objects are invalid. Fetch them again, and retry with exponential backoff.
- Hold a screen wake lock during a cook, and re-request it when the page becomes visible.
- Unlock audio on the Start tap so alarms can play later. Also show a full-screen visual alarm and vibrate.
- A reload loses the Bluetooth connections while the cooker keeps running. Save the session so the user can reconnect and resume. Start the resumed session with the setpoint at target.
- Make it an installable PWA with an offline cache. Asset paths must work under `/<repo>/`. Never swap to a new version during a cook.
- No analytics, trackers, third-party scripts or remote fonts. Set a restrictive Content Security Policy.

## 9. Screens

1. **Connect:** two device buttons with status, battery warning, and a reminder to close the Anova app.
2. **Setup:** target temperature, speed/evenness slider, saved bath setup, optional thickness, and a picture of the probe angle.
3. **Cook:** large core, bath and target temperatures, state, time to target once it's meaningful, a chart of core, bath, setpoint and planned path, estimated temperature by depth, and a STOP button that is always visible.
4. **Manual:** setpoint control and start/stop. This is the M1 test screen.
5. **Calibrate:** the cooldown test.
6. **Log:** past cooks and CSV export.

There is also a **debug panel** that shows raw frames in hex and copies them, so the owner can report hardware results easily.

Each log row holds the time, all eight probe temperatures, the selected and reported core sensor, interior channel count, probe mode, prediction state, validity status and estimated core, our fitted center and `tau`, fit quality, bath temperature, setpoint sent, setpoint read back, state and alerts. Store logs on the phone only.

## 10. Milestones

### M0: Scaffold and protocol

Project setup, CI, Pages deployment, protocol modules and fake devices.

**Done when:** all test vectors pass, CI is green, and `?mock=1` runs on the deployed page.

### M1: Manual control (hardware gate)

Connect, Manual and debug screens with real Bluetooth. No automatic control.

**Owner's checklist, using plain water:**

- [ ] The page connects to the Nano and shows the right water temperature and unit.
- [ ] The page connects to the probe, and its core reading looks right in ice water and warm water.
- [ ] Both stay connected together for 60 minutes.
- [ ] The setpoint changes up and down **mid-cook** without the cooker stopping.
- [ ] **Ramp test:** lid and sleeve off, lower the setpoint 0.2°F every 30 s for 10 min. Record whether the bath follows smoothly or lurches.
- [ ] Probe readings keep arriving with the probe in a sealed bag at cooking depth. Record the longest gap.
- [ ] Record what the cooker does when the page is closed mid-cook.
- [ ] Record what the cooker does when its timer expires.
- [ ] Note whether ASYNC updates arrive, and copy some raw frames.

**If the setpoint cannot be changed mid-cook:** test stop, set, start. If that also fails, stop the project here.

### M2: Simulation and controller

Simulator, Estimator, Planner, baseline, Supervisor and parameter sweep. Also replay any real logs from M1.

**Done when:** across the sweep, peak core is at most 1°F above target wherever the bath's cooling rate makes that possible. Report the cases where it isn't. Every rule in section 7 has a test. Tuned values and a results table are added to this doc.

### M3: Bath calibration (hardware gate)

Record a supervised plain-water cooldown for the actual bath setup. Compare the recorded curve with simulated cooling.

**Done when** the owner completes calibration and saves the measured curve for that setup.

### M4: Automatic control

Enable automatic setpoints behind a clear Start confirmation.

**First cooks:** plain water, then a 1.5 in steak, with the owner present throughout. Check the result with a separate thermometer. No poultry until several cooks have matched predictions.

**Evenness test:** cook two matching steaks, one at each end of the slider, and compare the cut faces.

## 11. Test strategy

- **Unit:** protocol vectors, fragmentation, malformed frames, unit conversion.
- **Property:** for any sequence of readings and dropouts, the Supervisor never sends a setpoint above the S1 limit.
- **Simulation:** the sweep in section 6, with a small version in CI.
- **Integration:** full cooks against fake devices, including a disconnect in each state, a hidden page, a reload mid-cook and a unit change.
- **Hardware:** the M1, M3 and M4 checklists, run by the owner.

## 12. Unverified assumptions

| Assumption | Risk if wrong | Checked in |
| --- | --- | --- |
| The Nano accepts setpoint changes mid-cook | Blocks the project | M1 |
| Chrome on this phone holds both connections reliably | May need a native app | M1 |
| Probe signal reaches the phone from inside the bath | May need a Combustion Display or Booster as a relay, which uses a different protocol | M1 |
| AN400-US00 uses the published Nano protocol (the docs don't list model numbers) | Decoder changes | M1 |
| The probe is safe to submerge. The owner has done it before | Probe damage | Owner confirms the generation |
| The Nano follows a slowly falling setpoint smoothly | Bath lurches; needs larger or slower steps | M1 |
| An open tub cools at about 0.5°F/min, and a fan roughly doubles it | Slower ramp, lower cap, or ice | M3 |
| Sensor spacing can be found or measured | Depth fit is less accurate; fall back to the coldest sensor | M2 |
| Heat conducted along the metal probe is small enough to correct | Center reads warm and the bath starts down too early | M2, M3 |
| Control parameters in section 6 | Overshoot or a slow cook | M2 |

## 13. References

| Source | Used for | License note |
| --- | --- | --- |
| [Anova Nano developer docs](https://developer.anovaculinary.com/docs/devices/nano/overview) | UUIDs, framing, scaling | |
| [anova-culinary/developer-project-nano](https://github.com/anova-culinary/developer-project-nano) at `2e91249` | `nano.proto`, reference client | Check `LICENSE` before copying |
| [felipecn/anova-ha](https://github.com/felipecn/anova-ha) at `07678a4` | Protocol example and Nano test vectors only. Home Assistant is not used in this project | No license file found. Do not copy code |
| [filmkorn/pyanova-nano](https://github.com/filmkorn/pyanova-nano) | Second client, connection quirks | Apache-2.0 |
| [combustion-inc/combustion-documentation](https://github.com/combustion-inc/combustion-documentation) at `89f2f24` | Probe specification, marked draft | |
| [combustion-inc/combustion-android-ble](https://github.com/combustion-inc/combustion-android-ble) | Byte order, probe test vector | MIT |
| [Chrome Web Bluetooth guide](https://developer.chrome.com/docs/capabilities/bluetooth) | Browser constraints | |
| [Chris Young, "SOUS SPEED"](https://www.youtube.com/watch?v=GapkjSTx3Ao) | The original manual technique | |

## 14. Revision 1 results (historical)

Run `npx tsx scripts/sweep-v1.ts` for the historical [864-case table](results/archive/sweep-v1.csv). These are simulation results only. No physical validation has been reported.

| Slab thickness | Mean constant bath minutes | Mean feedback minutes | Max core °C | Max near-surface °C |
| --- | ---: | ---: | ---: | ---: |
| 1 in | 47.60 | 42.99 | 55.00 | 55.00 |
| 1.5 in | 99.88 | 87.05 | 55.00 | 55.05 |
| 2 in | 171.26 | 158.04 | 54.98 | 55.48 |

Arrival is 1°F below a 55°C target. Both baths start preheated. The time comparison excludes initial heating. The model integrates for four hours in one-second steps using a symmetric half-slab, 0.04 m² total contact area, the section 6 thermal constants and a 750 W limited ideal heater with no firmware lag. The near-surface value uses the grid point nearest 5 mm. Sensors sample every five seconds with deterministic ±0.04°C noise. Placement and dropout scenarios are centered with no gap, offset by one quarter of the half-thickness with a 5 s gap, centered with a 30 s gap and offset with a 120 s gap. Gaps begin at five minutes. Long gaps force target. Results assume the fallback command succeeds.

The tested controller uses gain 0.65, lead of 180 + 60 / cooling seconds and an initial boost limited to five minutes of passive cooling. Cooling in °F/min is bounded to 0.3–1.5 for the initial cap. Thus the tested user maxima of 10, 15 and 25°F all produce the same effective cap for a given rate. The 90 minute limit includes preheat in the app. The model measures from immersion. All simulated core peaks met the 1°F limit in this sweep. Other targets, real heater dynamics, probe placement and dropped commands remain unverified.

Calibration is a supervised water-only Nano test. During automatic feedback the supervisor can request a return to target but cannot ensure delivery after a disconnect, phone failure or browser suspension. User-entered checks are attestations, not independent hardware verification.

## 15. Revision 2 implementation and results

The guided pane, simulator and model are implemented. No owner hardware sessions or angled-probe logs were available. The M1 and M3 checklists remain open. Passing tests in simulation never completes a physical check.

### Which controller runs

Cook uses automatic control with the predictive planner. Baseline and constant-bath comparisons remain in simulation. No mode commands below the final target. The optional dip remains off.

Each requested ceiling is reduced to at most 15 minutes of measured cooling at target, subject to the section 7 absolute limits. For example, 0.3°F/min permits 4.5°F of extra heat. The requested default remains 10°F. Both controllers use an 80% ramp budget in Custom and 70% for the fan steak preset. A lag over 1°F reduces that budget by 25% per plan down to 40% of its original value. The ramp waits for 0.2°F of movement and requests at most 0.5°F per step except for final corrections and safety writes. Native unit quantization can vary the physical step. The slider maps 0–8°F of requested headroom to a 0–1°F peak allowance at ¼ inch, then 8–18°F to 1–6°F. The baseline relies on the cooling limit and the modeled comparisons rather than enforcing a forecast peak at runtime.

The estimator replays measured bath samples through six symmetric slab modes with an extrapolated boundary at k/h. It searches thickness, projected pitch and center position and solves for a start temperature near the first cold reading. It uses the latest eight readings for the residual, excluding channels within 0.45°C of the bath. Geometry comes from the fit. No manufacturer spacing was verified. SENSOR_PITCH_MM is unset, and the 7 mm spacing used to generate synthetic probe readings is an assumption only. The depth display is an estimate.

Fit acceptance requires 30 seconds, three in-meat channels, RMS error below 0.8°C and uncertainty at most 0.5°C. Uncertainty is a heuristic based on residuals, disagreement with the coldest sensor and estimated tip placement. It is not a confidence interval. A persistent poor fit or discrepancy above 1.5°F against a warming or predicting probe ends boost after two minutes. Check water at two hours or 500 mL estimated loss, whichever comes first. The estimate uses 200 mL/h open and 400 mL/h with a fan.

### Simulation evidence

This section describes the [historical comparison](results/archive/sweep.csv). Run `npm run sweep` for the [current baseline](results/sweeps/regression-clean.csv) or `npm run stress` for [impaired runs](results/sweeps/regression-stress.csv). The [initial exploration](results/archive/sweep-unrestricted.csv) used unrestricted caps, a coarser pitch search and different stepping for the baseline. Eleven of its 324 planner runs exceeded the 1°F margin, all with one-inch slabs. That table is retained to expose failures. The comparison below uses the same step and fit checks in both feedback arms.

| Method | Mean minutes, 1 in | 1.5 in | 2 in | Overall mean | Highest center °C | Highest ¼ in °C | Core violations | Layer violations |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Constant | 47.57 | 99.85 | 171.22 | 106.21 | 55.0022 | 55.0022 | 0 | n/a |
| Baseline | 39.80 | 89.88 | 164.25 | 97.98 | 55.0022 | 55.5097 | 0 | 0 |
| Planner | 38.78 | 93.52 | 169.72 | 100.68 | 55.2100 | 56.1744 | 0 | 2 |

The baseline was faster on average and had fewer modeled layer violations. The planner was slightly faster for one-inch slabs. Fit uncertainty caused an early target fallback in 204 baseline and 180 planner runs. These counts are a major limitation. The apparent performance depends on those fallbacks. Do not interpret these comparisons as hardware validation.

The sweep covers 324 configurations per method, a 55°C target, 4 or 21°C initial food, 1–2 inch thickness in half-inch increments, 6/10/12 L, 200/375/450 W loss at 60°C, 8/10/18°F requested headroom and one or two pieces. Each independent finite-difference simulation runs for four hours starting at immersion. Arrival means first crossing 1°F below target. Loss changes 4% of reference per °C. The synthetic inner loop can track, interrupt heating for eight seconds after a decrease, or overcorrect. The variant column rotates those behaviors with angle, tip placement, deterministic noise, an early conductive bias and gaps of 0/5/30/120 seconds. Those perturbations are coupled, not a full independent factorial sweep. All commands are assumed delivered. A new validation set across other targets and real sensor traces is still needed.

### Physical validation

Calibration combines ASYNC observations with the connectivity interval and separates ice and warm samples. All nine steps have evidence stored locally against the selected device pair. The comparison tolerance of 1°C, 60-second bag interval, and ramp screening thresholds of 0.5°F between samples and 1°F lag are provisional. Check the actual motor and display. Sampled status cannot exclude brief stops between polls. The water-only setpoint test commands 140 → 138.2 → 140°F (60 → 59 → 60°C). The timer and ramp tests start at 140°F, and the falling ramp ends at a nominal 136°F. The closure check verifies the 140°F setpoint before saving. The guide resumes saved steps. With the same devices connected and idle, “Already done” accepts a prior observation as manual evidence toward completion. Reports distinguish it from automated checks. Device data and control calculations use Celsius internally. The display switch converts both instruments, setpoints, differences and rates together. CSV data stays in Celsius. Save the raw diagnostics before closing the page.

Follow the plain-water guide in README.md. Record the container, fill, lid, sleeve and fan. Pot cooldown can run independently of the hardware checklist with a verified idle Nano. It generates an optional setup name. After confirmation it heats to 145°F, automatically lowers to 120°F within ±0.5°F of the heating target, fits local slopes through 125°F, saves the curve and requests Stop. Hiding the page requests Stop. Confirm probe immersion limits and keep electrical equipment clear of water. Cook requires hardware guide completion for the connected pair, a matching calibrated pot, valid readings, an idle Nano and explicit confirmation. Wait until the bath is within 0.4°C of the commanded temperature before confirming insertion.

## 16. Fan-cooled steak benchmark

This profile uses the planner, while Custom retains the slope baseline. Section 15 and [sweep.csv](results/archive/sweep.csv) are historical mixed-scenario comparisons from commit edc8518. The previous means combine normal and impaired runs and should not be used as cooking-time estimates.

### Endpoint and assumptions

The performance goal is first crossing **130°F at the true simulated center** between 45 and 60 minutes inclusive, with the peak strictly below 131°F over four hours. The model starts at immersion in a preheated bath. The 129°F crossing is reported separately for comparison with earlier runs. A blank crossing means the model did not reach that endpoint in four hours. This measurement does not establish pasteurization.

One uniform 38.1 mm slab starts at 40°F. The 10 L bath has a 750 W heater, an open surface and a fan. Nominal heat loss is an assumed 375 W at 140°F, varying by 4% of that value per °C. At target this gives about 0.75°F/min of passive cooling. Diffusivity is 1.3 × 10⁻⁷ m²/s. The finite-difference model uses one-second integration, simulated probe samples every five seconds and a ten-second controller cycle. Probe readings are quantized to 0.05°C, water to 0.1°C and setpoints down to a native tenth. The probe prediction cross-check is synthetic. No physical thermometer or fan was measured.

### Controller changes

The estimator interpolates between depth grid points, searches from the outermost usable sensor and refines pitch and center locally. When a thickness hint is available it searches effective widths around that hint after five minutes to account for thermal response. Geometry priors guide the search separately from the fit residual. The confidence gates and two-minute fit timeout remain. The planner recalculates every 30 seconds. The preset limits headroom to the lesser of 12°F and 15 minutes of calibrated cooling. The nominal start is about 141.3°F. The ramp runs at 70% of the target cooling rate, about 0.53°F/min. A measured lag above 1°F during descent requests the final target immediately and prompts a fan check. If cooling is inadequate, commanding target cannot actively remove heat.

### Results

| Reference run | First 129°F | First 130°F | Peak center | Peak at ¼ inch |
| --- | ---: | ---: | ---: | ---: |
| Constant | 105.68 min | No crossing | 129.92°F | 129.92°F |
| Slope baseline with the same ramp budget | 63.73 min | No crossing | 129.92°F | 129.92°F |
| Tuned planner | 54.02 min | 58.88 min | 130.32°F | 131.45°F |

In the Celsius reference the Nano rounds 130°F down to 54.4°C (129.92°F). Residual heat carries the planner run across 130°F. The baseline encounters a fit fallback. The first downward write occurs at 38 minutes, the target setpoint is requested at 59 minutes and the modeled center peaks near minute 65. Actual decisions use feedback rather than these fixed times.

Run npm run benchmark for [performance](results/steak/performance.csv), [trace](results/steak/trace.csv) and [sensitivity](results/steak/sensitivity.csv). All 54 nominal perturbations passed with no fallback. They vary native units, 25/30/35° placement, three center offsets and three noise phases. They share the same slab and fan and are tuning cases, not independent physical validation. With a weaker 325 W fan the same setup takes about 62 minutes. Diffusivity from 1.1 to 1.5 × 10⁻⁷ m²/s shifts the time to roughly 53–69 minutes. The timing goal is not guaranteed for real steaks.

Run npm run faults for the separate [15 injected faults](results/steak/faults.csv). These cover dropouts, heater transients, probe disagreement, short insertion, angle errors, cooling loss and conduction. The goal column reports the timing and temperature criterion only. A protective fallback can intentionally miss the time window. At half cooling the 80% ramp trial peaked above 131°F. The 70% ramp plus lag response peaked at 130.77°F in the repeat case. Strong probe conduction still produced a transient fit error above 3°F. The model cannot establish behavior after a real connection loss.

The broad clean and stress regression tables use the original 55°C scenarios and the original 1°F-below-target arrival criterion. Their results are separate from this benchmark. Test the actual bath before enabling real heating.

## Cook settings in v16

The center target comes from the selected protein, cut and doneness or a manual value. The speed slider sets requested bath headroom from 0 to 18°F. Zero gives a constant bath. At +4°F the modeled allowance is +0.5°F at ¼ inch. At +8°F it is +1°F, increasing to +6°F at +18°F. The tuned fan steak starts at +12°F with its original 12°F upper limit. The app displays the effective cap after the cooling and absolute limits. Changing these controls does not send a command to the Nano. The CSV includes control mode, cut ID, assumed diffusivity and requested boost.

The slab model keeps 0.130 mm²/s for all beef steaks. Boneless chicken breast and thigh start at 0.139 and 0.131 mm²/s, rounded midpoints of the white and dark meat ranges in [Baldwin, Table A.1](https://douglasbaldwin.com/sous-vide.html). These are starting assumptions. Heat transfer, slab geometry and probe placement still need physical validation. Check the coldest point independently. The chicken profiles start at 165°F and 175°F, with a 165°F minimum for guided chicken sessions. See [USDA guidance](https://www.foodsafety.gov/food-safety-charts/safe-minimum-internal-temperatures). The model does not compute a pasteurization hold.

### In-progress cooks and sensor transitions

Before tracking, suggest the coldest valid T1–T6 channel before the reported surface and ambient indices. At food confirmation, lock the user's selection or the displayed suggestion to the current probe. Keep this channel through Hold, reconnect and target-only resume. Ignore other channels for core selection even when colder. If the locked channel leaves the eligible range, reject the sample and retain the lock. The usual stale-reading timeout applies. Constrain the slab center to within half a sensor spacing of the lock and use the same channel for warm fitting. Record the lock in the CSV. The diagram is schematic and displays coldest and locked positions separately. Retain the probe’s core index for diagnostics. Those boundaries are estimates of placement. Historical logs without boundary and mode fields replay with T1–T6 assumed available in normal inserted mode. Such replays cannot establish the exact reason a packet was rejected.

A starting spread over 3°C across at least three interior readings more than 1°C below the bath selects a warm-start model. It estimates the dominant thermal time constant from core changes and the integrated bath-to-core temperature difference. The latest interval checks the prediction. Collect samples at 10-second intervals for the first four observations, then approximately every 30 seconds. The warm error describes one-step core predictions. The slab error describes the spatial profile. Effective thickness and depth predictions from the warm model are approximate. Omit unqualified time constants and depth estimates from new logs.

Check lag only against a verified lower setpoint matching the plan. Wait at least ten seconds after first observing that drop and require a bath sample after the write. A manual override still pauses control. On confirmed core reacquisition, discard the old fit. Hold stays at the target. Boost and descent pause and request the final setpoint. Invalid mode and missing insertion never qualify as a new baseline.

## Long cooks during a probe outage

A long cook starts with a constant Nano setpoint. Physical dial changes never pause long-cook monitoring. Display and log the actual setting without writing it back. Attachment and resume require a valid reading from the running Nano. Keep the original goal for timing and backfill. Once each channel reaches the lower bound, warn after 30 seconds below range and escalate immediately below 140°F. Alert immediately above range even during warmup. If the bath stays in range, suggest checking bag immersion and probe placement. A modeled core cannot detect loss of immersion. If the probe disconnects or the last packet reaches ten seconds of age, the timer switches to a core estimate. The estimate starts from the last accepted reading on the locked sensor and follows each live bath measurement using the dominant thermal mode from the warm-start estimator. Only real probe readings train the model. Until a fit passes the quality checks, the model assumes a 2-inch beef slab. Bone, shape, placement and long gaps can all affect accuracy.

The clock keeps separate measured and estimated counters. Both require the core and live bath within ±5°F of target at the interval boundaries. Switching sources starts a new interval. The combined total triggers the goal alert once, including the estimated portion when present. The Nano keeps holding. During model use, save each valid Nano interval with its original predictions and whether it counted. On reconnect, align consecutive probe records by session, sequence and sample period. Only the overlap with recorded bath intervals can replace estimated credit. Count the overlap as measured when both the locked core and the bath were in range at their respective endpoints. Preserve estimates without coverage. Reevaluate the goal after each batch and notify on crossings in either direction.

Compare each aligned probe measurement to the original model interpolated at its reconstructed sample time. Display mean absolute error, maximum absolute error and signed bias with the number of comparisons. The comparison is diagnostic and never trains the estimator.

Use live T7 and T8 as an advisory immersion check. After two minutes with the core within 2°F and both outer sensors within 3°F of the bath, record each sensor’s deficit relative to the bath. Compare subsequent readings to the cooler of core and bath, allowing for that deficit. Warn once after 30 continuous seconds of T8 at least 3°F cooler and T7 at least 2°F cooler, or either at least 6°F cooler. Rearm after a minute back near equilibrium. These provisional thresholds need physical validation. This check never controls the heater or changes time credit.

An unscheduled probe loss lasting a minute raises an alert. Fresh accepted readings on the locked channel automatically replace the estimate. A difference over 1°F prompts a placement check. Loss of the Nano, invalid motor or setpoint, prolonged invalid sensor reports, or hiding the page with low power off still interrupts monitoring. Reloading a saved timer requires review and fresh readings from both devices. Estimates never feed the speed controller or change the heater setting.

### Screen sleep and long cooks

Low power releases the screen wake lock and checks the Nano about every ten seconds. With direct reads and a valid log, schedule status check-ins every minute or every five minutes. Frequent reads remain available. Keep GATT connected and suspend the stale-stream timer only during the planned wait. Require a fresh frame when the check runs. Use live bath estimates until consecutive log entries replace them. Check the recovered readings for excursions and handle cooling. Read at most 60 entries per request and shorten the next wait while catching up. On log failure fall back to frequent reads. The probe firmware controls its own sample rate. Pack large recovered histories in blocks of 300 entries for local storage.

The phone can suspend timers, alerts and Bluetooth. Save a checkpoint on hide and track gaps separately from healthy background observations. On return require a fresh Nano poll. Give reconnects up to one minute before pausing for review. Never start or retarget a heater to recover from sleep.

For a screen-off gap without bath history, credit the intersection of the gap with consecutive in-range records from the locked probe sensor. Require the same session, matching period and aligned sequence anchors. Treat this as probe-only time. Include it in the goal and display it separately from measured bath-and-core and modeled time. Never interpolate missing log records. A discarded tab still requires manual resume.

### Early insertion during preheat

Allow an early core lock when water is below the preheat band. For a handle initially more than 10°C below the bath, watch for T8 rising at least 20°F to within 20°F of the water, at least 15°F above the chosen core channel, while that same channel rises at least 5°F. On detection, lock the selected sensor or the coldest eligible channel and start tracking immediately. If the lock fails, request the final setpoint. Manual early confirmation starts the same controller. Estimate the bath rise from up to 90 seconds of distinct Nano readings, using a forecast floor of 1°F/min. With a good fit, search for the highest reachable bath setting that allows 30 seconds of margin before cooling, propagating initial core uncertainty with the slowest thermal mode. Recalculate on each fit without raising a lowered setting. During tracking, when even immediate ramp-down predicts a center peak over target +0.5°F or a peak above the slider limit at ¼ inch on a good fit, request the final setpoint directly. Existing lag protection takes precedence. The Nano cannot actively cool the bath.
