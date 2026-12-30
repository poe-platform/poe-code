import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

const divider = "v 0 80 0 0 0 0 40 10 0\nr 0 0 80 0 0 1000\nr 80 0 80 80 0 1000\nw 80 80 0 80 0\ng 0 80 0 96 0";

test("DC divider obeys Ohm and Kirchhoff laws", () => {
  const sim = new CircuitSimulation(parseCircuit(divider));
  const state = sim.step();
  expect(state.elements[1]!.voltage).toBeCloseTo(5, 9);
  expect(state.elements[1]!.current).toBeCloseTo(0.005, 9);
  expect(state.elements[2]!.current).toBeCloseTo(state.elements[1]!.current, 9);
  expect(state.elements[0]!.current).toBeCloseTo(0.005, 9);
});

test("an ungrounded closed circuit uses a reference without changing branch physics", () => {
  const sim = new CircuitSimulation(parseCircuit(divider.split("\n").slice(0, -1).join("\n")));
  expect(sim.step().elements[1]!.current).toBeCloseTo(0.005, 9);
});

test("RC charging follows the analytical exponential and saved capacitor voltage", () => {
  const source = "$ 1 0.00001 10 50 5\nR 0 0 -32 0 0 0 40 5 0\nr 0 0 80 0 0 1000\nc 80 0 80 80 0 0.000001 1\ng 80 80 80 96 0";
  const sim = new CircuitSimulation(parseCircuit(source));
  const state = sim.advance(0.001);
  expect(state.time).toBeCloseTo(0.001, 12);
  expect(state.elements[2]!.voltage).toBeCloseTo(5 - 4 / Math.E, 2);
});

test("RL current follows the analytical exponential", () => {
  const source = "$ 1 0.000001 10 50 5\nR 0 0 -32 0 0 0 40 5 0\nr 0 0 80 0 0 100\nl 80 0 80 80 0 0.1 0\ng 80 80 80 96 0";
  const sim = new CircuitSimulation(parseCircuit(source));
  expect(sim.advance(0.001).elements[2]!.current).toBeCloseTo(0.05 * (1 - 1 / Math.E), 4);
});

test("rejects singular circuits and exhausted work budgets explicitly", () => {
  expect(() => new CircuitSimulation(parseCircuit("R 0 0 -32 0 0 0 40 5 0\nR 0 0 -32 0 0 0 40 10 0")).step()).toThrow("singular");
  const sim = new CircuitSimulation(parseCircuit(divider), { maxSteps: 1 });
  sim.step();
  expect(() => sim.step()).toThrow("step limit");
});

test("independent simulations do not share state; reset restores initial conditions", () => {
  const circuit = parseCircuit(divider);
  const a = new CircuitSimulation(circuit), b = new CircuitSimulation(circuit);
  a.step(); a.step();
  expect(b.step().time).toBe(circuit.timeStep);
  a.reset();
  expect(a.step()).toEqual(b.snapshot());
});

test("differential probes measure both terminals without loading either rail", () => {
  const source = "R 192 208 128 208 0 0 40 5 0\nR 192 256 128 256 0 0 40 2 0\np 192 208 192 256 0";
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[2]!.voltages).toEqual([5, 2]);
  expect(state.elements[2]!.voltage).toBe(3);
  expect(state.elements[2]!.currents).toHaveLength(2);
  for (const current of state.elements[2]!.currents) expect(Math.abs(current)).toBe(0);
});
