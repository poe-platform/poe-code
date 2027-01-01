import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./bipolar-diode-damping-native.json" with { type: "json" };

// Public terminal measurements cover sine/square drive, three base loads,
// and no diode, a separate diode branch, or a collector clamp.
for (const control of controls) test(`bipolar and diode switching: ${control.name}`, () => {
  const simulation = new CircuitSimulation(parseCircuit(control.source));
  let step = 0;
  for (const sample of control.samples) {
    while (step < sample.step) { simulation.step(); step++; }
    const state = simulation.snapshot();
    for (const [index, voltages] of sample.voltages.entries())
      for (const [pin, voltage] of voltages.entries())
        expect(state.elements[index]!.voltages[pin]).toBeCloseTo(voltage, 8);
  }
});
