import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Public Falstad canvas controls omit the unsolved current-source caption,
// then show the signed current after the first step.
test.each([
  [-0.002, "-2 mA"],
  [0.002, "2 mA"],
  [1e-15, "1.00e-15 A"]
] as const)("current source %s A has no false zero caption before a solve", (current, caption) => {
  const circuit = parseCircuit(`i 160 96 160 192 0 ${current}\nr 160 96 256 96 0 1000\nw 256 96 256 192 0\nw 256 192 160 192 0\ng 160 192 160 224 0`);
  const simulation = new CircuitSimulation(circuit);
  expect(renderCircuit(circuit, simulation.snapshot())).not.toContain(">0 A</text>");
  expect(renderCircuit(circuit, simulation.step())).toContain(`>${caption}</text>`);
  simulation.reset();
  expect(renderCircuit(circuit, simulation.snapshot())).not.toContain(">0 A</text>");
});
