import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./ring-counter-xml.native.json" with { type: "json" };

// Unmodified XML exports and XML defaults observed through the public API.
test.each(controls)("XML ring counter preserves terminal count and saved outputs: $name", ({ source, frames }) => {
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

test.each(["0", "1", "17", "2.5", "Infinity"])("rejects unsupported XML ring counter size %s", count => {
  expect(() => parseCircuit(`<cir><RingCounter x="0 0 16 0" bi="${count}"/></cir>`)).toThrow("decade output count");
});

test.each(['bo="2"', 'v12="5"', 'v2="NaN"'])("rejects unsupported XML ring counter data %s", attribute => {
  expect(() => parseCircuit(`<cir><RingCounter x="0 0 16 0" ${attribute}/></cir>`)).toThrow();
});
