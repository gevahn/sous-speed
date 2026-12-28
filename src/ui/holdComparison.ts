import { duration, type Checkpoint } from "../control/longCook";
import { comparison } from "../control/probeHistory";
import type { Temperature } from "../temperature";
import { plotSession } from "./chart";

export function renderComparison(
  id: string,
  c: Checkpoint | undefined,
  d: Temperature,
) {
  const box = document.getElementById(id) as HTMLDetailsElement;
  const h = c?.history;
  const key = [c?.started, h?.samples.length, d.unit].join("/");
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.hidden = true;
  box.ontoggle = null;
  box.replaceChildren();
  if (!c || !h?.samples.length) return;
  const { n, mean, worst, bias, credited, replaced } = comparison(c);
  const probeOnly = c.probeOnly ?? 0;
  if (!n && !credited && !replaced && !probeOnly) return;
  box.hidden = false;
  const summary = document.createElement("summary");
  const delta = credited + probeOnly - replaced;
  summary.textContent =
    "Backfill · " +
    duration(credited) +
    " measured · " +
    (probeOnly ? duration(probeOnly) + " probe only · " : "") +
    (delta === 0
      ? "total unchanged"
      : (delta > 0 ? "+" : "−") + duration(Math.abs(delta)) + " net");
  const score = document.createElement("span");
  score.style.display = "block";
  score.textContent = n
    ? "Model error · " +
      d.difference(mean, 2) +
      " average absolute · " +
      d.difference(worst, 2) +
      " worst"
    : "";
  summary.append(score);
  box.append(summary);
  const details = document.createElement("p");
  details.textContent =
    duration(replaced) +
    " estimated time replaced. " +
    (n
      ? n +
        " matched T" +
        (c.sensor + 1) +
        " readings aligned by log sequence. Average bias (model minus probe) " +
        (bias > 0 ? "+" : "") +
        d.difference(bias, 2) +
        "."
      : "");
  box.append(details);
  if (!n) return;
  const legend = document.createElement("div");
  legend.innerHTML = "<b>Measured</b> · <em>Model</em> · time from first match";
  const canvas = document.createElement("canvas");
  canvas.setAttribute(
    "aria-label",
    "Recovered locked sensor and original model temperatures",
  );
  box.append(legend, canvas);
  const draw = () => {
    if (!box.open || !canvas.clientWidth) return;
    const rows = h.samples
      .filter((s) => s.model !== undefined)
      .map(
        (s) =>
          [s.at, s.model, s.t[c.sensor]] as [
            number,
            number | undefined,
            number,
          ],
      );
    if (rows.length)
      plotSession(canvas, rows, d.unit === "F", h.period * 1.5, true);
  };
  box.ontoggle = draw;
  draw();
}
