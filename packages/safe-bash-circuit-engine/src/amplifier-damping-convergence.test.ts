import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./amplifier-damping-convergence-native.json" with { type: "json" };

// Uninterrupted public terminal captures. The independent clipping controls
// repeat three seeds; compare whole trajectories, never mixed per-step ranges.
test.each(controls)("diode convergence after amplifier damping: $name", ({ name, source, traces }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  const [amplifier, diode] = name === "unchanged fuzz" ? [5, 14] : [0, 7];
  const actual = traces[0]!.map(() => {
    const state = sim.step();
    return [state.elements[amplifier!]!.voltages[2]!, state.elements[diode!]!.voltages[0]!];
  });
  const error = Math.min(...traces.map(trace => Math.max(...trace.flatMap((values, n) =>
    values.map((voltage, pin) => Math.abs(voltage - actual[n]![pin]!))))));
  // The full fuzz network retains a separately recorded sub-microvolt residual.
  expect(error).toBeLessThan(name === "unchanged fuzz" ? 1e-6 : 1e-8);
});
