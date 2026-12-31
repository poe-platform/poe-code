import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import native from "./tapped-transformer-reset.native.json" with { type: "json" };

// Native recordings cover zero/primary/split-secondary drives, both integration
// methods, and actual ground versus zero-volt rails with saved winding currents.
test.each(native.cases)("tapped transformer import and Reset match native: $name", entry => {
  const circuit = parseCircuit(entry.source), original = structuredClone(circuit);
  const sim = new CircuitSimulation(circuit);
  for (const frames of [entry.frames, entry.resetFrames, entry.resetFrames]) {
    let step = 0;
    for (const frame of frames) {
      while (step < frame.step) { sim.step(); step++; }
      const state = sim.snapshot();
      expect(state.time).toBeCloseTo(frame.step * circuit.timeStep, 14);
      expect(state.elements[0]!.voltages).toEqual(frame.voltages);
      const [primary, upper, lower] = frame.windings;
      const currents = [primary!, -primary!, upper!, lower! - upper!, -lower!];
      state.elements[0]!.currents.forEach((value, pin) => expect(value).toBeCloseTo(currents[pin]!, 12));
    }
    sim.reset();
    expect(sim.snapshot().time).toBe(0);
    expect(sim.snapshot().elements[0]!.voltages).toEqual([0, 0, 0, 0, 0]);
    expect(sim.snapshot().elements[0]!.currents).toEqual([0, 0, 0, 0, 0]);
  }
  expect(circuit).toEqual(original);
});
