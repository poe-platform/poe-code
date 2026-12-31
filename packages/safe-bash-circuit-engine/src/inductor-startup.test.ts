import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import native from "./inductor-startup.native.json" with { type: "json" };

// Recorded public CircuitJS1 frames; CI never needs a browser or native simulator.
test.each(native.cases)("matches native inductor startup and reset: $name", entry => {
  for (const source of [entry.source, entry.legacy]) {
    const circuit = parseCircuit(source), original = structuredClone(circuit);
    const sim = new CircuitSimulation(circuit);
    for (const frames of [entry.frames, entry.resetFrames]) {
      let step = 0;
      for (const frame of frames) {
        while (step < frame.step) { sim.step(); step++; }
        const state = sim.snapshot();
        expect(state.time).toBeCloseTo(frame.step * circuit.timeStep, 14);
        frame.elements.forEach((expected, index) => {
          expect(state.elements[index]!.current).toBeCloseTo(expected.current, 10);
          expect(state.elements[index]!.voltage).toBeCloseTo(expected.voltage, 7);
        });
      }
      sim.reset();
    }
    expect(circuit).toEqual(original);
  }
});

test.each([false, true])("validates saved histories in file order (reversed=%s)", reversed => {
  const coils = ["l 80 0 80 80 0 .1 .1 .2", "l 80 80 80 160 0 .2 .2 .3"];
  const circuit = parseCircuit([
    "r 0 0 80 0 0 10", ...(reversed ? coils.reverse() : coils),
    "g 80 160 80 192 0", "R 0 0 -48 0 0 0 40 2 0"
  ].join("\n"));
  const sim = new CircuitSimulation(circuit);
  // The first failed history resets before the next winding is validated.
  expect(sim.snapshot().elements.slice(1, 3).map(e => e.current)).toEqual(reversed ? [.3, .2] : [.2, .2]);
});

test.each([1e-11, 1e-10, 1.00001e-10])("uses the native 0.1 nA compatibility tolerance: %s", saved => {
  const sim = new CircuitSimulation(parseCircuit(`r 0 0 80 0 0 10
l 80 0 80 80 0 .1 0 .03
l 80 80 80 160 0 .2 ${saved} -.02
g 80 160 80 192 0
R 0 0 -48 0 0 0 40 2 0`));
  expect(sim.snapshot().elements.slice(1, 3).map(e => e.current)).toEqual(saved <= 1e-10 ? [0, saved] : [.03, -.02]);
});
