import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import fixture from "./bipolar-startup-recovery-native.json" with { type: "json" };

test("saved bipolar feedback can settle before a recovery guess replaces its operating point", () => {
  const simulation = new CircuitSimulation(parseCircuit(fixture.source));
  for (const sample of fixture.samples) {
    const state = simulation.step();
    expect(state.time).toBe(sample.time);
    for (const [index, voltages] of sample.voltages.entries())
      for (const [pin, voltage] of voltages.entries())
        expect(state.elements[index]!.voltages[pin]).toBeCloseTo(voltage, 8);
  }
});
