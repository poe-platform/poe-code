import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import controls from "./decimal-sampling-native.json" with { type: "json" };

// Public canvas readouts and terminal probes independently establish display
// sampling across imported gate outputs, isolated PN junctions and clock edges.
test.each(controls)("$name displays the completed interval", ({ source, frames }) => {
  const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
  const display = circuit.elements.findIndex(e => e.kind === "decimal-display");
  for (let reset = 0; reset < 2; reset++) {
    expect(simulation.snapshot().elements[display]!.displayValue ?? 0).toBe(0);
    for (const frame of frames) {
      const state = simulation.step(frame.dt);
      expect(state.elements[display]!.displayValue).toBe(frame.display);
      expect(renderCircuit(circuit, state)).toContain(`text-anchor="middle">${frame.display}</text>`);
      frame.v.forEach((pins, index) => pins.forEach((voltage, pin) => {
        expect(state.elements[index]!.voltages[pin]).toBeCloseTo(voltage, 10);
      }));
    }
    simulation.reset();
  }
});
