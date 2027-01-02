import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import circuits from "./opamp-rail-convergence-native.json" with { type: "json" };

// Public API measurements, with the decision stream seeded after import.
// A repeated Newton solution still needs a valid amplifier segment.
test.each(circuits)("amplifier rail convergence preserves $name", ({ source, samples }) => {
  const simulation = new CircuitSimulation(parseCircuit(source), { maxWork: 1e12 });
  let step = 0;
  for (const sample of samples) {
    while (step < sample.step) { simulation.step(); step++; }
    const state = simulation.snapshot();
    for (const [i, pins] of sample.voltages.entries()) for (const [pin, voltage] of pins.entries())
      expect(state.elements[i]!.voltages[pin]).toBeCloseTo(voltage, 8);
  }
});
