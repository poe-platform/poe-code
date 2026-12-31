import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./controlled-startup-native.json" with { type: "json" };

// Public simulator samples: independent inverters expose each startup solve.
test.each(controls)("controlled-source startup: $name", ({ source, samples }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  for (const expected of samples) {
    const state = sim.step();
    for (const [index, voltages] of expected.entries())
      for (const [pin, voltage] of voltages.entries())
        expect(state.elements[index]!.voltages[pin]).toBeCloseTo(voltage, 12);
  }
});


test.each(controls.filter(({ name }) => [
  "VCVS-constant-0.001", "cv-square-0.0005", "ci-square-0.0005", "VCCS-square-0.0005"
].includes(name)))("Reset clears controlled-source secant history: $name", ({ source, samples }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  for (const _sample of samples) sim.step();
  sim.reset();
  for (const expected of samples) {
    const state = sim.step();
    for (const [index, voltages] of expected.entries())
      for (const [pin, voltage] of voltages.entries())
        expect(state.elements[index]!.voltages[pin]).toBeCloseTo(voltage, 12);
  }
});
