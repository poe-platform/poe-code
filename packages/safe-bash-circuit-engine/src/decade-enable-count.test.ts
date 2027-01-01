import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import { elementPins } from "./geometry.js";
import controls from "./decade-enable-count.native.json" with { type: "json" };

// Public API imports preserve the enable flag but omit its terminal on a
// two-output ring counter. Larger counters retain their independent enable.
test.each(controls)("ring counter terminal count matches native: $name", ({ source, postCount }) => {
  const circuit = parseCircuit(source);
  expect(elementPins(circuit.elements[0]!, circuit.flags)).toHaveLength(postCount);
  expect(new CircuitSimulation(circuit).snapshot().elements[0]!.voltages).toHaveLength(postCount);
});
