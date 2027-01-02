import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import circuits from "./opamp-stable-feedback-native.json" with { type: "json" };

// Unchanged public sources, measured through CircuitJS1. The deterministic
// segment-decision stream starts at seed 1 after import, before any timestep.
test.each(circuits)("stable feedback preserves public $name terminal states", ({ source, samples }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  let step = 0;
  for (const sample of samples) {
    while (step < sample.step) { simulation.step(); step++; }
    const state = simulation.snapshot();
    for (const [i, pins] of sample.voltages.entries()) for (const [pin, voltage] of pins.entries())
      expect(state.elements[i]!.voltages[pin]).toBeCloseTo(voltage, 8);
  }
});

test("Reset restarts stable amplifier segment decisions", () => {
  const { source, samples } = circuits.find(circuit => circuit.name === "fuzz")!;
  const simulation = new CircuitSimulation(parseCircuit(source));
  const final = samples.at(-1)!;
  for (let step = 0; step < final.step; step++) simulation.step();
  // Reset clears saved capacitor bias, so compare repeated resets rather than
  // the imported circuit's different initial condition.
  simulation.reset();
  for (let step = 0; step < final.step; step++) simulation.step();
  const firstReset = simulation.snapshot();
  simulation.reset();
  for (let step = 0; step < final.step; step++) simulation.step();
  expect(simulation.snapshot()).toEqual(firstReset);
});

test("stable feedback remains bounded by cumulative work", () => {
  const simulation = new CircuitSimulation(parseCircuit(circuits[0]!.source), { maxWork: 100_000 });
  expect(() => simulation.step()).not.toThrow();
  expect(() => { for (let step = 0; step < 10_000; step++) simulation.step(); }).toThrow("work limit");
  simulation.reset();
  expect(() => simulation.step()).not.toThrow();
});
