import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./opamp-feedback-native.json" with { type: "json" };

// Public simulator measurements include rail selection, saved bias, stable
// low-gain feedback, inverter propagation, and feedback switched on after startup.
test.each(controls)("op-amp feedback matches live $name", ({ source, samples }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  for (const frame of samples) {
    const state = sim.step();
    for (const [i, voltages] of frame.entries()) for (const [pin, voltage] of voltages.entries())
      expect(state.elements[i]!.voltages[pin]).toBeCloseTo(voltage, 8);
  }
});

test.each(controls.filter(row => row.name === "unchanged public amp-Schmitt startup"
  || row.name === "feedback-startup-native-10"
  || row.name === "delayed-feedback-connected-1"))("Reset preserves $name initialization", ({ source, samples }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  for (let step = 0; step < samples.length; step++) sim.step();
  sim.reset();
  for (const frame of samples) {
    const state = sim.step();
    for (const [i, voltages] of frame.entries()) for (const [pin, voltage] of voltages.entries())
      expect(state.elements[i]!.voltages[pin]).toBeCloseTo(voltage, 8);
  }
});
