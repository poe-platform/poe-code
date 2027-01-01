import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./diode-observer-native.json" with { type: "json" };

// Public API: uninterrupted 16/128-step runs, repeated with three random seeds.
// The op-amp observes the diode through an ideal input and drives its own load.
// Compare a complete observed trajectory, never a mixture of per-step ranges.
test.each(controls)("junction observer: $name", ({ source, traces }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  const actual = Array.from({ length: traces[0]!.length }, () => sim.step().elements[1]!.voltages[1]!);
  const error = Math.min(...traces.map(trace => Math.max(...trace.map((value, i) => Math.abs(value - actual[i]!)))));
  expect(error).toBeLessThan(1e-10);
});
