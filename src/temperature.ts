// Absolute temperatures inside the controller, probe decoder and CSV are Celsius.
// Differences and rates scale without the 32-degree offset.
export type Unit = "C" | "F";
export const celsius = (f: number) => (f - 32) / 1.8;
export const fahrenheit = (c: number) => c * 1.8 + 32;
export function temperature(unit: Unit) {
  const symbol = "°" + unit;
  const fromC = (c: number) => (unit === "F" ? fahrenheit(c) : c);
  const toC = (v: number) => (unit === "F" ? celsius(v) : v);
  const delta = (c: number) => (unit === "F" ? c * 1.8 : c);
  const format = (c: number, digits = 1) => fromC(c).toFixed(digits) + symbol;
  const difference = (c: number, digits = 1) =>
    delta(c).toFixed(digits) + symbol;
  const rate = (degreesF: number) => difference(degreesF / 1.8, 2) + "/min";
  return { unit, symbol, fromC, toC, delta, format, difference, rate };
}
export type Temperature = ReturnType<typeof temperature>;
export const benchTarget = celsius(140);
export const benchLower = benchTarget - 1;
export const rampTarget = (step: number) => benchTarget - (step * 0.2) / 1.8;
