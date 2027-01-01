import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./opamp-saturated-startup-native.json" with { type: "json" };

// Public API controls load the positive input from an output divider. A rail
// whose solved input requests the opposite segment is not a settled startup.
test.each(controls)("saturated amplifier startup: $name", ({ source, voltages }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  for (const frame of voltages) {
    const state = simulation.step();
    for (const [i, pins] of frame.entries()) for (const [pin, voltage] of pins.entries())
      expect(Math.abs(state.elements[i]!.voltages[pin]! - voltage)).toBeLessThan(1e-8);
  }
});
