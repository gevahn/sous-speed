import { celsius, type Temperature } from "../temperature";

export type Cut = {
  id: string;
  name: string;
  protein: "Beef" | "Chicken";
  alpha: number;
  // Proposed culinary starting points in °F. Use a common beef model.
  preferred: number;
  tip: string;
};
// Thermal diffusivity in mm²/s. Chicken estimates are rounded midpoints
// from the white and dark muscle ranges in Baldwin, Appendix A, Table A.1.
export const cuts: Cut[] = [
  {
    id: "steak",
    name: "Steak",
    protein: "Beef",
    alpha: 0.13,
    preferred: 131,
    tip: "Place the tip at the center of the thickest part.",
  },
  {
    id: "ribeye",
    name: "Ribeye",
    protein: "Beef",
    alpha: 0.13,
    preferred: 134,
    tip: "Keep the probe in the lean eye, clear of the fat seam.",
  },
  {
    id: "strip",
    name: "NY strip",
    protein: "Beef",
    alpha: 0.13,
    preferred: 132,
    tip: "Measure the lean center away from the fat cap.",
  },
  {
    id: "filet",
    name: "Tenderloin",
    protein: "Beef",
    alpha: 0.13,
    preferred: 130,
    tip: "Probe the thickest section of the filet.",
  },
  {
    id: "sirloin",
    name: "Sirloin",
    protein: "Beef",
    alpha: 0.13,
    preferred: 131,
    tip: "Check the thickest section and watch thinner edges.",
  },
  {
    id: "porterhouse",
    name: "Porterhouse",
    protein: "Beef",
    alpha: 0.13,
    preferred: 132,
    tip: "Avoid the bone. Check both muscles separately before serving.",
  },
  {
    id: "breast",
    name: "Breast",
    protein: "Chicken",
    alpha: 0.139,
    preferred: 165,
    tip: "Use a boneless breast. Probe the thick end and verify the coldest part separately.",
  },
  {
    id: "thigh",
    name: "Thigh",
    protein: "Chicken",
    alpha: 0.131,
    preferred: 175,
    tip: "Use boneless thighs in one layer. Check each piece separately.",
  },
];
export function choices(cut: Cut) {
  return cut.protein === "Chicken"
    ? [
        { label: "Classic", f: 165 },
        { label: cut.id === "thigh" ? "Tender thigh" : "Firmer", f: 175 },
      ]
    : [
        { label: "Medium rare", f: cut.preferred },
        { label: "Medium", f: 140 },
        { label: "Medium well", f: 150 },
        { label: "Well done", f: 160 },
      ];
}
export function foodControls(setTarget: (c: number) => void) {
  const select = (id: string) =>
    document.getElementById(id) as HTMLSelectElement;
  const protein = select("protein"),
    cut = select("cut"),
    done = select("doneness");
  const current = () => cuts.find((c) => c.id === cut.value) ?? cuts[0];
  let optionsKey = "";
  let editingCustom = false;
  function populate() {
    const available = cuts.filter((c) => c.protein === protein.value);
    cut.replaceChildren(...available.map((c) => new Option(c.name, c.id)));
  }
  populate();
  function render(scale: Temperature, target: number) {
    const c = current();
    const key = c.id + scale.unit;
    if (key !== optionsKey) {
      done.replaceChildren(
        ...choices(c).map(
          (o) =>
            new Option(
              o.label + " · " + scale.format(celsius(o.f)),
              String(o.f),
            ),
        ),
        new Option("Custom", "custom"),
      );
      optionsKey = key;
    }
    const match = choices(c).find(
      (o) => Math.abs(celsius(o.f) - target) < 0.001,
    );
    done.value = match && !editingCustom ? String(match.f) : "custom";
    document.getElementById("centerTarget")!.textContent = Number.isFinite(
      target,
    )
      ? scale.format(target)
      : "—";
    document.getElementById("cutTip")!.textContent = c.tip;
    document.getElementById("foodSafety")!.textContent =
      c.protein === "Chicken"
        ? "Chicken · Verify " +
          scale.format(celsius(165)) +
          " at the coldest point with a separate thermometer. The Nano may round the bath setting down. Hold does not verify doneness. Validate predictions with beef before using poultry."
        : "Whole beef steaks · USDA recommends " +
          scale.format(celsius(145)) +
          " with a 3-minute rest. A lower doneness target alone does not establish pasteurization.";
  }
  const choose = () => {
    editingCustom = false;
    setTarget(celsius(current().preferred));
  };
  protein.onchange = () => {
    populate();
    choose();
  };
  cut.onchange = choose;
  done.onchange = () => {
    editingCustom = done.value === "custom";
    if (done.value === "custom") {
      if (select("preset").value === "steak") setTarget(celsius(130));
      const input = document.querySelector<HTMLInputElement>("#target")!;
      input.addEventListener(
        "blur",
        () => {
          editingCustom = false;
        },
        { once: true },
      );
      input.focus();
      input.select();
    } else setTarget(celsius(Number(done.value)));
  };
  function restore(id: string) {
    const choice = cuts.find((c) => c.id === id);
    if (!choice) return;
    editingCustom = false;
    protein.value = choice.protein;
    populate();
    cut.value = choice.id;
  }
  return { current, render, restore };
}
