import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./decade-reference.native.json" with { type: "json" };

// Public API observations of every counter input driven through a resistor
// or by a 555 output. Only counter outputs provide a ground reference.
test.each(controls)("decade input reference: $name", ({ source, frames }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  for (const frame of frames) {
    const actual = simulation.step();
    frame.forEach((voltages, element) => {
      expect(actual.elements[element]!.voltages).toHaveLength(voltages.length);
      voltages.forEach((voltage, pin) => expect(actual.elements[element]!.voltages[pin]).toBeCloseTo(voltage, 10));
    });
  }
});
