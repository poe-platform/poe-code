import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Live Falstad: flag 4 adds a 1 MΩ pull-down independently of display mode.
// getCurrent() remains zero for this indicator; terminal currents still account
// for the physical load when recovering wire currents.
test.each([0, 1, 2, 3, 4, 5, 6, 7])("logic-output flags %i preserve the pull-down load", flags => {
  const circuit = parseCircuit(`$ 1 .0001 10 50 5 50
M 160 128 224 128 ${flags} 2.5
r 80 128 160 128 0 1000000
R 80 128 32 128 0 0 40 5`);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.voltage).toBe(flags & 4 ? 2.5 : 5);
  expect(state.elements[0]!.current).toBe(0);
  expect(state.elements[0]!.currents[0]).toBe(flags & 4 ? 2.5e-6 : 0);
  expect(state.elements[1]!.current).toBe(flags & 4 ? 2.5e-6 : 0);
});

test("an isolated XML pull-down indicator supplies its own ground reference", () => {
  const circuit = parseCircuit('<cir><M x="160 128 224 128" f="4" th="2.5"/></cir>');
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.voltage).toBe(0);
});

test("wire currents include the indicator pull-down", () => {
  const circuit = parseCircuit(`R 0 0 -32 0 0 0 40 5
w 0 0 80 0 0
M 80 0 112 0 4 2.5`);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[1]!.current).toBe(5e-6);
  expect(state.elements[0]!.current).toBeCloseTo(-5e-6, 12);
});
