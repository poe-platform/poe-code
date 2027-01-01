import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./opamp-switching-native.json" with { type: "json" };

// Unchanged public circuits, measured with a reproducible browser random stream.
// Check whole switching trajectories, not independent per-frame envelopes.
test.each(controls)("$name preserves its switching trajectory", ({ source, dt, steps, edges, checkpoints, indices }) => {
  for (let repeat = 0; repeat < 2; repeat++) {
    const simulation = new CircuitSimulation(parseCircuit(source));
    const observed = new Map<number, number[]>(), previous = new Map<number, boolean>();
    let checkpoint = 0;
    for (let step = 1; step <= steps; step++) {
      const state = simulation.step(dt);
      for (const key of Object.keys(edges)) {
        const index = Number(key), high = state.elements[index]!.voltages[2]! > 0;
        if (!observed.has(index)) observed.set(index, []);
        if (step > 1 && previous.get(index) !== high) observed.get(index)!.push(step);
        previous.set(index, high);
      }
      const expected = checkpoints[checkpoint];
      if (expected?.step === step) {
        expected.voltages.forEach((pins, i) => pins.forEach((voltage, p) => {
          expect(Math.abs(state.elements[indices[i]!]!.voltages[p]! - voltage)).toBeLessThan(1e-8);
        }));
        checkpoint++;
      }
    }
    expect(Object.fromEntries(observed)).toEqual(edges);
    expect(checkpoint).toBe(checkpoints.length);
  }
});
