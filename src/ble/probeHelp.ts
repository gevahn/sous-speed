// Only report the last operation actually observed. A successful service
// lookup may be cached, and says nothing about the current signal.
export function probeAdvice(stage: string) {
  if (stage === "Finding service" || stage === "Finding status")
    return "Bluetooth opened but probe discovery failed. Check that you chose the thermometer itself. If it repeats, close other thermometer apps and reselect the probe.";
  if (stage.includes("notification"))
    return "Notifications did not start. Close other thermometer apps and retry with direct reads.";
  if (
    stage.includes("status") ||
    stage.includes("read") ||
    stage.includes("Read")
  )
    return "The status channel was found but the read failed. Close other thermometer apps and retry this probe. If it repeats, compare broadcasts in Calibration.";
  return "Bluetooth could not open a session. Check the probe is out of its charger and close other thermometer apps or tabs. Retry this probe before changing its position.";
}
export function stageLabel(stage: string) {
  if (stage === "Connecting") return "Open connection";
  if (stage === "Finding service") return "Find service";
  if (stage === "Finding status") return "Find status channel";
  if (stage === "Reading status" || stage.startsWith("Retrying direct"))
    return "Read first temperature";
  if (stage === "Enabling probe notifications") return "Enable notifications";
  if (stage === "Waiting for first probe notification")
    return "Wait for notification";
  return "";
}
