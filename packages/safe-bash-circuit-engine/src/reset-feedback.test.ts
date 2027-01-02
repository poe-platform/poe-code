import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./reset-feedback-native.json" with { type: "json" };

// Measured through actual public Reset button clicks, not fresh imports.
// Each run begins with seed 1 for amplifier segment decisions.
test.each(controls)("Reset preserves measured feedback state in $name", ({ source, runs }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  for (const run of runs) {
    if (run.mode !== "import") simulation.reset();
    let step = 0;
    for (const sample of run.samples) {
      while (step < sample.step) { simulation.step(); step++; }
      const state = simulation.snapshot();
      for (const [i, pins] of sample.voltages.entries()) for (const [pin, voltage] of pins.entries())
        expect(state.elements[i]!.voltages[pin]).toBeCloseTo(voltage, 8);
    }
  }
});
