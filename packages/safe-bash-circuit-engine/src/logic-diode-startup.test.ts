import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./logic-diode-startup.native.json" with { type: "json" };

// Public CircuitJS1 observations cover independent and gate-loaded PN junctions,
// plus the unchanged duty-cycle and low-duty 555 examples. A digital element
// must not impose a global voltage bound on the diode's Newton update.
test.each(controls)("digital/diode startup matches live terminals: $name", ({ source, frames }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  for (const frame of frames) {
    const actual = simulation.step();
    expect(actual.elements).toHaveLength(frame.length);
    frame.forEach((voltages, element) => {
      expect(actual.elements[element]!.voltages).toHaveLength(voltages.length);
      voltages.forEach((voltage, pin) => expect(actual.elements[element]!.voltages[pin]).toBeCloseTo(voltage, 10));
    });
  }
});
