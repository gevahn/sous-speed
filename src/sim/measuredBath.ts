// Aggregate estimates from the 10 L water-only cooldown with the fan off. Rates in °F/min.
// The controller sees the app's block fit. The plant uses a separate integral fit.
export const measuredBath = {
  litres: 10,
  rate: 0.548907,
  gradient: 0.0222575,
  controllerRate: 0.564202,
  effectiveWatts: 862.27,
};
export type MeasuredBath = typeof measuredBath;
export function lossWatts(b: MeasuredBath, f: number) {
  return (
    (Math.max(0, b.rate + b.gradient * (Math.min(f, 145) - 130)) *
      4184 *
      b.litres) /
    108
  );
}
