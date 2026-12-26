import { steakRun } from "./steakRun";
self.onmessage = ({ data }) => {
  const { strategy, alpha, lossScale } = data;
  self.postMessage(steakRun(strategy, { alpha, lossScale }));
};
