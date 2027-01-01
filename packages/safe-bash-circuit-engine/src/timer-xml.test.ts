import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./timer-xml.native.json" with { type: "json" };

// Unmodified XML exports and XML defaults observed through the public API.
test.each(controls)("XML timer preserves optional terminals and default state: $name", ({ source, frames }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  for (const frame of frames) {
    const state = simulation.step(frame.dt);
    expect(state.time).toBeCloseTo(frame.time, 15);
    frame.elements.forEach((element, i) => {
      expect(state.elements[i]!.voltages).toHaveLength(element.postCount);
      element.voltages.forEach((voltage, pin) => expect(state.elements[i]!.voltages[pin]).toBeCloseTo(voltage, 12));
    });
  }
});

