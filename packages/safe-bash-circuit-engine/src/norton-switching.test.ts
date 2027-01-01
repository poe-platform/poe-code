import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import fixture from "./norton-switching-native.json" with { type: "json" };

test("the public Norton sawtooth retains its measured rail-crossing intervals over four periods", () => {
  const simulation = new CircuitSimulation(parseCircuit(fixture.source), { maxWork: 1e9, maxSteps: 60000 });
  let completed = 0;
  for (const sample of fixture.samples) {
    while (completed < sample.step) { simulation.step(); completed++; }
    const state = simulation.snapshot();
    expect(state.time).toBe(sample.time);
    for (const [index, voltages] of sample.voltages.entries())
      for (const [pin, voltage] of voltages.entries())
        expect(Math.abs(state.elements[index]!.voltages[pin]! - voltage)).toBeLessThan(1e-7);
  }
});

// Independent public controls preserve saved-bias startup and open-loop rails.
test.each(fixture.controls)("$name retains its measured Norton terminals", ({ source, indices, samples }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  let completed = 0;
  for (const sample of samples) {
    while (completed < sample.step) { simulation.step(); completed++; }
    const state = simulation.snapshot();
    sample.voltages.forEach((pins, index) => pins.forEach((voltage, pin) => {
      expect(state.elements[indices[index]!]!.voltages[pin]).toBeCloseTo(voltage, 10);
    }));
  }
});
