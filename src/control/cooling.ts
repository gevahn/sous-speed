import { slope, type Point } from "./Controller";
import { fahrenheit } from "../protocol/nano";
export type Bath = {
  container: string;
  litres: number;
  lid: boolean;
  sleeve: boolean;
  fan: boolean;
  rate: number;
  gradient: number;
};
export function curve(points: Point[]) {
  const rates: Point[] = [];
  const size = Math.max(3, Math.floor(points.length / 8));
  for (let i = 0; i + size <= points.length; i += size) {
    const block = points.slice(i, i + size);
    rates.push([
      fahrenheit(block.reduce((s, p) => s + p[1], 0) / block.length),
      -108 * slope(block),
    ]);
  }
  const gradient = Math.max(0, slope(rates));
  const rate =
    rates.reduce((s, [t, v]) => s + v + (130 - t) * gradient, 0) / rates.length;
  return { rate, gradient };
}
export function coolingAt(b: Bath | undefined, f: number) {
  return b
    ? Math.max(
        0.01,
        Math.min(b.rate + b.gradient * (Math.min(145, f) - 130), 3),
      )
    : 0.3;
}
