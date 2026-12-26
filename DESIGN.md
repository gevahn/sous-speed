# Sous Speed: design doc

A local web app that cooks sous vide faster by running the bath hot while the food's core is cold, then bringing the bath down to the target temperature as the core arrives.

**Audience:** the coding agent that will build this, and the owner who will run the hardware tests.

**Status:** Feedback prototype deployed for supervised testing. Hardware verification pending. Real automatic operation requires the locally recorded checks, pot calibration and shadow review. The original milestones below describe the intended validation sequence. The wire formats below come from published sources. Nothing here has been run against the owner's hardware, and the control parameters have not been simulated. See [Unverified assumptions](#12-unverified-assumptions).

## 1. Summary

- Static web page on GitHub Pages, opened in Chrome on an Android phone sitting next to the pot.
- The page connects over Web Bluetooth to two devices at once:
  - **Cooker:** Anova Precision Cooker Nano 2.0, model AN400-US00, 750 W, Bluetooth only.
  - **Probe:** Combustion Predictive Thermometer, sealed in the bag with the food.
- No server, account or cloud. After the first load it works offline.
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
- Active cooling hardware. The app may tell the user to add ice.
- Declaring food safe or pasteurized. The app must not show "safe" or "pasteurized".

## 3. Architecture

```
 Combustion probe --notify--> ProbeClient --+
                                            +--> Session --> UI, log
 Anova Nano <--write/notify--> NanoClient --+       |
        ^                                           v
        +---------- setpoint ---------------- Controller (pure)
```

| Module | Responsibility |
| --- | --- |
| `protocol/cobs`, `protocol/nano`, `protocol/probe` | Pure byte encoding and decoding. No Bluetooth or DOM. |
| `ble/NanoClient`, `ble/ProbeClient` | Connections, reassembly, command queue, reconnects. |
| `control/Controller` | Pure function: state and readings in, desired setpoint and state out. |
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

There is no documented "is cooking" field. The Home Assistant client infers it from motor speed plus start, stop and alert events. Do the same.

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

**Temperatures:** read bytes 8-20 as one 104-bit little-endian integer. Sensor `i` (T1 is 0) is `(n >> (13 * i)) & 0x1fff`, and °C = `raw * 0.05 - 20`. Use `BigInt`, or byte shifts.

**Virtual sensors:** core is T1 + value (0-5), surface is T4 + value, and ambient is T5 + value. Treat core values 6 and 7 as T1.

**Test vector** from Combustion's own test suite: `89 00 da 00 d7 0d 07 33 05 d5 18 74 1a` decodes to `-13.15, 67.2, 258.4, 160.55, 225.6, 114.5, 189.75, 22.3` °C.

Use only readings in **normal** mode. In instant-read mode, only the first sensor is valid. The probe's ambient sensor is inside the bag, so it is not the water temperature. Use the Nano for that.

## 6. Control

### Why this isn't a plain PID

The heater can push the bath up, but nothing pulls it down. It cools only by losing heat to the room, so the app must start the descent **before** the core reaches target. PID assumes it can push both ways.

### States

`IDLE -> PREHEAT -> BOOST -> TAPER -> HOLD -> DONE`, plus `SAFE` (section 7) and `MANUAL`.

- **PREHEAT:** bath heads to target + boost. Prompt the user to add the food when it's ready.
- **BOOST:** setpoint is at the cap.
- **TAPER:** setpoint follows the control law down.
- **HOLD:** setpoint equals target. Do not go back to boost automatically.

### Control law, version 1

Run every 10 s:

```
rate     = smoothed slope of core over the last 2 min
corePred = core + LEAD * rate
setpoint = target + clamp(GAIN * (target - corePred), 0, BOOST)
```

Enter HOLD once `corePred >= target - 0.3°C`. After TAPER begins, the setpoint may only move down, except in `MANUAL`.

| Parameter | Starting value | Notes |
| --- | --- | --- |
| `BOOST` | 15°F | User range 0-25°F |
| `GAIN` | 1.0 | Tune in simulation |
| `LEAD` | 300 s | Should depend on the measured cooling rate |
| Smallest setpoint change sent | 0.5°F | Avoids needless writes |
| Fastest setpoint write rate | One per 10 s | Safety writes are exempt |

**These are starting guesses, not tuned values.** M2 must replace them with values backed by simulation.

### Control law, version 2 (only if version 1 misses the goals)

Keep a 1-D slab model of the food inside the app, fitted live to the measured bath and core. Every 30 s, simulate forward: "if the setpoint dropped to target now, how high would the core peak?" Stay in BOOST until that peak reaches target, then drop. This handles different thicknesses without hand tuning.

### Simulator

- **Food:** 1-D slab, heated from both sides. Start from diffusivity 1.3e-7 m²/s, conductivity 0.45 W/m·K, surface coefficient 300 W/m²·K.
- **Bath:** well mixed, 8 L, heater limited to 750 W, loss proportional to (bath - room), and heat drawn by the food.
- **Sensors:** noise, 5 s polling, dropouts of 5 to 120 s, and a probe placed off-center.

Sweep thickness (1, 1.5 and 2 in), starting temperature (fridge and room), bath volume (5-12 L), cooling rate (0.3-1.5°F/min) and boost (10-25°F). For each run, report time to reach target - 1°F, peak core, and peak temperature 5 mm below the surface, against a constant-temperature bath. The last figure shows the cost of speed: a thicker overcooked band.

### Cooldown calibration

A guided screen heats plain water to about 145°F, sets 130°F, logs the descent and fits the cooling rate. Save the result per named pot. Warn that a lid, a different water level or a different pot invalidates it. If no calibration exists, assume slow cooling.

If the bath cannot cool fast enough, show "Add ice" with an approximate amount, and carry on safely if the user ignores it.

## 7. Safety requirements

The Supervisor enforces these regardless of what the Controller asks for.

| # | Condition | Required behavior |
| --- | --- | --- |
| S1 | Any setpoint | Never above target + `BOOST`, target + 25°F, or 180°F, whichever is lowest |
| S2 | No valid probe reading for 30 s while above target | Set the setpoint to target, enter SAFE, sound the alarm |
| S3 | Cooker disconnected | Alarm at once, retry, and on reconnect write a safe setpoint first. Tell the user the bath may still be hot and to use the cooker's own controls |
| S4 | Page hidden during BOOST or TAPER | Try to set the setpoint to target immediately. Resume only when the user confirms |
| S5 | Setpoint written | Read it back. After two mismatches, enter SAFE |
| S6 | Setpoint changed on the cooker itself | Treat as manual override: pause control and ask |
| S7 | Water low, water leak, motor stuck or over temperature | Send stop, then alarm |
| S8 | Implausible reading: core jumps more than 5°F between readings, or probe reports not inserted | Discard it. If it persists for 30 s, apply S2 |
| S9 | BOOST lasts longer than a limit (default 90 min) | Set the setpoint to target and alert |
| S10 | Unit unknown, or changed during a cook | Send no setpoint until the unit is re-read |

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
2. **Setup:** target temperature, boost amount and pot. Default boost 15°F.
3. **Cook:** large core, bath and target temperatures, state, time to target once it's meaningful, a chart of core, bath and setpoint, and a STOP button that is always visible.
4. **Manual:** setpoint control and start/stop. This is the M1 test screen.
5. **Calibrate:** the cooldown test.
6. **Log:** past cooks and CSV export.

There is also a **debug panel** that shows raw frames in hex and copies them, so the owner can report hardware results easily.

Each log row holds the time, all eight probe temperatures, the chosen core sensor, bath temperature, setpoint sent, setpoint read back, state and alerts. Store logs on the phone only.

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
- [ ] Probe readings keep arriving with the probe in a sealed bag at cooking depth. Record the longest gap.
- [ ] Record what the cooker does when the page is closed mid-cook.
- [ ] Record what the cooker does when its timer expires.
- [ ] Note whether ASYNC updates arrive, and copy some raw frames.

**If the setpoint cannot be changed mid-cook:** test stop, set, start. If that also fails, stop the project here.

### M2: Simulation and controller

Simulator, Controller, Supervisor and parameter sweep.

**Done when:** across the sweep, peak core is at most 1°F above target wherever the pot's cooling rate makes that possible. Report the cases where it isn't. Every rule in section 7 has a test. Tuned values and a results table are added to this doc.

### M3: Shadow mode and calibration (hardware gate)

The app shows the setpoint it would choose, and the owner applies it by hand. Add the calibration and logging screens.

**Done when:** the owner completes one calibration and one shadow cook, and the logs agree reasonably with the simulator.

### M4: Automatic control

Enable automatic setpoints behind a clear Start confirmation.

**First cooks:** plain water, then a 1.5 in steak, with the owner present throughout. Check the result with a separate thermometer. No poultry until several cooks have matched predictions.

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
| Open-pot cooling is about 1°F per minute | More ice prompts, or less boost | M3 |
| Control parameters in section 6 | Overshoot or a slow cook | M2 |

## 13. References

| Source | Used for | License note |
| --- | --- | --- |
| [Anova Nano developer docs](https://developer.anovaculinary.com/docs/devices/nano/overview) | UUIDs, framing, scaling | |
| [anova-culinary/developer-project-nano](https://github.com/anova-culinary/developer-project-nano) at `2e91249` | `nano.proto`, reference client | Check `LICENSE` before copying |
| [felipecn/anova-ha](https://github.com/felipecn/anova-ha) at `07678a4` | Working client behavior, Nano test vectors | No license file found. Read it for behavior, but do not copy code |
| [filmkorn/pyanova-nano](https://github.com/filmkorn/pyanova-nano) | Second client, connection quirks | Apache-2.0 |
| [combustion-inc/combustion-documentation](https://github.com/combustion-inc/combustion-documentation) at `89f2f24` | Probe specification, marked draft | |
| [combustion-inc/combustion-android-ble](https://github.com/combustion-inc/combustion-android-ble) | Byte order, probe test vector | MIT |
| [Chrome Web Bluetooth guide](https://developer.chrome.com/docs/capabilities/bluetooth) | Browser constraints | |
| [Chris Young, "SOUS SPEED"](https://www.youtube.com/watch?v=GapkjSTx3Ao) | The original manual technique | |

## 14. Model results and current implementation

Run npm run sweep for the full [864-case table](sweep.csv). These are simulation results only. No physical validation has been reported.

| Slab thickness | Mean constant bath minutes | Mean feedback minutes | Max core °C | Max near-surface °C |
| --- | ---: | ---: | ---: | ---: |
| 1 in | 47.60 | 42.99 | 55.00 | 55.00 |
| 1.5 in | 99.88 | 87.05 | 55.00 | 55.05 |
| 2 in | 171.26 | 158.04 | 54.98 | 55.48 |

Arrival is 1°F below a 55°C target. Both baths start preheated. The time comparison excludes initial heating. The model integrates for four hours in one-second steps using a symmetric half-slab, 0.04 m² total contact area, the section 6 thermal constants and a 750 W limited ideal heater with no firmware lag. The near-surface value uses the grid point nearest 5 mm. Sensors sample every five seconds with deterministic ±0.04°C noise. Placement and dropout scenarios are centered with no gap, offset by one quarter of the half-thickness with a 5 s gap, centered with a 30 s gap and offset with a 120 s gap. Gaps begin at five minutes. Long gaps force target. Results assume the fallback command succeeds.

The tested controller uses gain 0.65, lead of 180 + 60 / cooling seconds and an initial boost limited to five minutes of passive cooling. Cooling in °F/min is bounded to 0.3–1.5 for the initial cap. Thus the tested user maxima of 10, 15 and 25°F all produce the same effective cap for a given rate. The 90 minute limit includes preheat in the app. The model measures from immersion. All simulated core peaks met the 1°F limit in this sweep. Other targets, real heater dynamics, probe placement and dropped commands remain unverified.

Calibration is a supervised water-only Nano test. Shadow mode never sends an automatic correction. During automatic feedback the supervisor can request a return to target but cannot ensure delivery after a disconnect, phone failure or browser suspension. User-entered checks are attestations, not independent hardware verification.
