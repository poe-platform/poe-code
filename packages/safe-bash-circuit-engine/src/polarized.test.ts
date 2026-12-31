import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

const circuit = (voltage: number, attributes = "") => parseCircuit(`<cir ts=".0001"><R x="100 100 60 100" maxv="${voltage}"/><r x="100 100 100 180" r="100"/><pc x="100 180 100 260" c=".00001" vd="0" ${attributes}/><g x="100 260 100 292"/></cir>`);

test.each([
  [5, "", 4.999763038919793], [-.5, "", -.49997630389197967],
  [-1, "", -.9999526077839593], [-2, 'mv="3"', -1.9999052155679187],
  [5, 'sr="10"', 4.9994667552640415]
])("polarized capacitor matches live Falstad at 10 ms: %s V %s", (voltage, attributes, expected) => {
  const state = new CircuitSimulation(circuit(voltage, attributes)).advance(.01);
  expect(state.elements[2]!.voltage).toBeCloseTo(expected, 11);
  expect(state.elements[2]!.current).toBeCloseTo((voltage - expected) / 100, 11);
});

test("polarized capacitor stops at the observed reverse voltage crossing", () => {
  const sim = new CircuitSimulation(circuit(-1.01));
  expect(sim.advance(.0046).elements[2]!.voltage).toBeCloseTo(-.999354260016312, 11);
  expect(() => sim.step()).toThrow("capacitor exceeded max reverse voltage");
  sim.reset();
  // Reset starts at the native .001 V default; h = dt / (2 C) = 5 ohms.
  expect(sim.step().elements[2]!.voltage).toBeCloseTo(-1.01 - 100 * (-1.01 - .001) / 105, 11);
});

test.each(['mv="0"', 'sr="10000"'])("reverse voltage limit uses terminal voltage, including %s", attributes => {
  expect(() => new CircuitSimulation(circuit(-2, attributes)).step()).toThrow("capacitor exceeded max reverse voltage");
});

test("polarized capacitor retains saved charge, series resistance and reverse limit", () => {
  const c = parseCircuit('<cir><pc x="0 0 80 0" c=".00001" vd="2.5" iv=".001" sr="10" mv="3"/></cir>');
  expect(c.elements[0]!.params).toEqual([.00001, 2.5, 10, .001, 3]);
  expect(new CircuitSimulation(c).snapshot().elements[0]!.voltage).toBe(2.5);
  expect(renderCircuit(c, new CircuitSimulation(c).snapshot())).toContain(">+</text>");
});

test("rejects invalid reverse limits", () => {
  for (const value of ["-1", "NaN", "Infinity"])
    expect(() => circuit(5, `mv="${value}"`)).toThrow();
});
