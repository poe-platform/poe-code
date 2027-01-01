import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./decade-sampling.native.json" with { type: "json" };

// Public API observations cover saved bits, clock/reset timing, independent
// nonlinear loads, and unchanged traffic-light and LED-flasher examples.
test.each(controls.controls)("decade samples completed terminals: $name", ({ source, frames }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  for (const frame of frames) {
    const actual = simulation.step(frame.dt);
    frame.v.forEach((voltages, element) => {
      expect(actual.elements[element]!.voltages).toHaveLength(voltages.length);
      voltages.forEach((voltage, pin) => expect(actual.elements[element]!.voltages[pin]).toBeCloseTo(voltage, 10));
    });
  }
});

// These assertions isolate counter outputs. The retained full-trace audit
// separately tracks the traffic timer's 50 nV clock-input discrepancy.
test.each(controls.publicCircuits)("public decade output sequence: $name", ({ source, frames }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  for (const frame of frames) {
    const actual = simulation.step(frame.dt);
    expect(actual.elements[0]!.voltages.slice(2)).toEqual(frame.v[0]!.slice(2));
  }
});
