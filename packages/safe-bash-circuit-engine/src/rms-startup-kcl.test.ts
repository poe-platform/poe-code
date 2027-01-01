import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import native from "./rms-startup-kcl.json" with { type: "json" };

// Fresh public API samples identify the two startup steps with a larger
// candidate KCL residual at the shared emitter node.
test("public RMS converter preserves the measured shared-emitter startup", () => {
  const simulation = new CircuitSimulation(parseCircuit(native.source));
  for (let step = 1; step <= 32; step++) {
    const state = simulation.step(), frame = native.frames.find(f => f.step === step);
    if (!frame) continue;
    for (const [element, values] of [[44, frame.transistor44], [74, frame.transistor74]] as const)
      values.forEach((v, pin) => expect(state.elements[element]!.voltages[pin]).toBeCloseTo(v, 8));
  }
});

// Vary gain and excitation independently so the shared-damping correction
// cannot be fitted to the public example's particular operating point.
test.each(native.controls)("RMS feedback startup at beta $beta, $frequency Hz, $amplitude V", ({ source, frames }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  let step = 0;
  for (const frame of frames) {
    while (step < frame.step) { simulation.step(); step++; }
    const state = simulation.snapshot();
    for (const [index, element] of [1, 44, 74].entries())
      frame.voltages[index]!.forEach((v, pin) => expect(state.elements[element]!.voltages[pin]).toBeCloseTo(v, 8));
  }
});
