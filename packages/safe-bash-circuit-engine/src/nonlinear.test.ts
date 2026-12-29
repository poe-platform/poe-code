import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

test("silicon diode load solves Shockley and Kirchhoff equations", () => {
  const circuit = parseCircuit("R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nd 100 0 100 80 0\ng 100 80 100 96 0");
  const state = new CircuitSimulation(circuit).step();
  const diode = state.elements[2]!;
  expect(diode.voltage).toBeGreaterThan(0.5);
  expect(diode.voltage).toBeLessThan(0.8);
  expect(diode.current).toBeCloseTo((5 - diode.voltage) / 1000, 8);
  expect(diode.current).toBeCloseTo(1e-14 * Math.expm1(diode.voltage / (0.805904783 / Math.log1p(1e14))), 8);
});

test("reverse diode blocks and a red LED has a higher forward drop", () => {
  const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nd 100 80 100 0 0\ng 100 80 100 96 0";
  const reverse = new CircuitSimulation(parseCircuit(source)).step();
  expect(Math.abs(reverse.elements[1]!.current)).toBeLessThan(1e-10);
  const led = new CircuitSimulation(parseCircuit(source.replace("d 100 80 100 0 0", "162 100 0 100 80 0 1 0 0"))).step();
  expect(led.elements[2]!.voltage).toBeGreaterThan(1.5);
  expect(led.elements[2]!.voltage).toBeLessThan(2.2);
  expect(led.elements[1]!.current).toBeCloseTo(led.elements[2]!.current, 8);
});

test("op-amp negative feedback follows its input and open loop saturates at its rails", () => {
  const source = "a 100 100 200 100 0 15 -15\nR 100 116 68 116 0 0 40 3 0\nw 100 84 200 84 0\nw 200 84 200 100 0\nr 200 100 200 180 0 1000\ng 200 180 200 196 0";
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[4]!.voltage).toBeCloseTo(3, 3);
  const saturated = new CircuitSimulation(parseCircuit("a 100 100 200 100 0 15 -15\nR 100 116 68 116 0 0 40 4 0\nR 100 84 68 84 0 0 40 3 0\nr 200 100 200 180 0 1000\ng 200 180 200 196 0")).step();
  expect(saturated.elements[3]!.voltage).toBeCloseTo(15, 8);
});

test.each([false, true])("diode OR gate with second input %s", high => {
  const source = `R 0 0 -32 0 0 0 40 0 0\nR 0 80 -32 80 0 0 40 ${high ? 5 : 0} 0\nd 0 0 100 0 0\nd 0 80 100 80 0\nw 100 0 100 80 0\nr 100 80 100 160 0 1000\ng 100 160 100 176 0`;
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[5]!.voltage).toBeGreaterThanOrEqual(high ? 4 : -1e-6);
  expect(state.elements[5]!.voltage).toBeLessThan(high ? 5 : 1e-6);
});

test("reports nonlinear convergence failure instead of returning guessed measurements", () => {
  const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nd 100 0 100 80 0\ng 100 80 100 96 0";
  expect(() => new CircuitSimulation(parseCircuit(source), { maxIterations: 1 }).step()).toThrow("converge");
});
