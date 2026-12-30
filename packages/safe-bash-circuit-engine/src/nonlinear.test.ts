import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

test("silicon diode load solves Shockley and Kirchhoff equations", () => {
  const circuit = parseCircuit("R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nd 100 0 100 80 0\ng 100 80 100 96 0");
  const state = new CircuitSimulation(circuit).step();
  const diode = state.elements[2]!;
  expect(diode.voltage).toBeGreaterThan(0.5);
  expect(diode.voltage).toBeLessThan(0.8);
  expect(diode.current).toBeCloseTo((5 - diode.voltage) / 1000, 8);
});

test("reverse diode blocks and a red LED has a higher forward drop", () => {
  const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nd 100 80 100 0 0\ng 100 80 100 96 0";
  const reverse = new CircuitSimulation(parseCircuit(source)).step();
  expect(reverse.elements[2]!.current).toBeCloseTo(-1.7143528192808883e-7, 10);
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

test("a charged bridge filter converges through the interval when all diodes block", () => {
  // Unchanged electrical records from the public fullrectf.txt example.
  const source = `$ 1 0.000019999999999999998 3.1763992386181834 50 5 48
v 96 336 96 48 0 1 40 5 0 0 0.5
w 96 48 224 48 0
w 224 48 224 112 0
d 224 112 288 176 1 0.805904783
d 224 240 288 176 1 0.805904783
d 160 176 224 112 1 0.805904783
d 160 176 224 240 1 0.805904783
w 224 240 224 336 0
w 224 336 96 336 0
w 160 176 160 272 0
w 288 176 336 176 0
w 160 272 336 272 0
c 336 176 336 272 0 0.000102 3.5256269570800893
w 336 176 416 176 0
w 336 272 416 272 0
r 416 176 416 272 0 430`;
  const sim = new CircuitSimulation(parseCircuit(source));
  for (let i = 0; i < 1500; i++) {
    const state = sim.step(), e = state.elements;
    expect(e[12]!.voltage).toBeGreaterThan(0);
    expect(e[12]!.voltage).toBeLessThan(5);
    expect(Math.abs(e[12]!.current + e[15]!.current - e[3]!.current - e[4]!.current)).toBeLessThan(1e-9);
  }
});

// Black-box measurements from the public simulator, with ideal voltage bias.
test.each([
  ["d", "0", 0.4, 0.0003909067646292978],
  ["d", "1 0.805904783", 0.5, 0.0027025697392811547],
  ["d", "2 default", 0.6, 0.018678470990546998],
  ["d", "1 0.6", 0.5, 0.14468902409886228],
  ["162", "0 1 0 0", 1.6, 0.000060524237472170514],
  ["162", "1 2.1024259 1 0 0 0.01", 1.8, 0.00289075328181242],
  ["162", "2 old-default-led 1 0 0 0.01", 2.1024259, 1]
])("%s %s reproduces the measured current at %s V", (type, fields, voltage, current) => {
  const source = `R 0 0 -32 0 0 0 40 ${voltage} 0\n${type} 0 0 0 80 ${fields}\ng 0 80 0 96 0`;
  expect(new CircuitSimulation(parseCircuit(source)).step().elements[1]!.current).toBeCloseTo(current, 10);
});
