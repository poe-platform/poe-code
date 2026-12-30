import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

const series = "R 0 0 -32 0 0 0 40 5 0\nw 0 0 80 0 0\ns 80 0 160 0 0 false false\nr 160 0 160 80 0 1000\ng 160 80 160 96 0";

test("series wire and closed switch currents obey Kirchhoff's current law", () => {
  const state = new CircuitSimulation(parseCircuit(series)).step();
  expect(state.elements[3]!.current).toBeCloseTo(0.005, 12);
  expect(state.elements[1]!.current).toBeCloseTo(0.005, 12);
  expect(state.elements[2]!.current).toBeCloseTo(0.005, 12);
});

test("branch wire currents include all downstream loads and preserve orientation", () => {
  const source = "R 0 0 -32 0 0 0 40 6 0\nw 0 0 80 0 0\nw 160 0 80 0 0\nr 80 0 80 80 0 1000\nr 160 0 160 80 0 2000\ng 80 80 80 96 0\ng 160 80 160 96 0";
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[1]!.current).toBeCloseTo(0.009, 12);
  expect(state.elements[2]!.current).toBeCloseTo(-0.003, 12);
});

test("an ideal wire cycle chooses finite currents satisfying every junction", () => {
  const source = "R 0 0 -32 0 0 0 40 5 0\nw 0 0 80 0 0\nw 80 0 40 80 0\nw 40 80 0 0 0\nr 80 0 160 0 0 1000\ng 160 0 176 0 0";
  const state = new CircuitSimulation(parseCircuit(source)).step();
  const [supply, ab, bc, ca, load] = state.elements.map(element => element.current);
  expect([supply, ab, bc, ca, load].every(Number.isFinite)).toBe(true);
  expect(supply! + ab! - ca!).toBeCloseTo(0, 12);
  expect(-ab! + bc! + load!).toBeCloseTo(0, 12);
  expect(-bc! + ca!).toBeCloseTo(0, 12);
});

test("parallel ideal wires need not share equally but their total feeds the load", () => {
  const source = "R 0 0 -32 0 0 0 40 5 0\nw 0 0 80 0 0\nw 0 0 80 0 0\nr 80 0 160 0 0 1000\ng 160 0 176 0 0";
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[1]!.current + state.elements[2]!.current).toBeCloseTo(0.005, 12);
});

test("finite input values cannot publish non-finite electrical state", () => {
  const source = "c 0 0 80 0 0 1e308 1e308\ng 0 0 0 16 0\nr 80 0 0 0 0 1000";
  expect(() => new CircuitSimulation(parseCircuit(source)).step()).toThrow();
});

test("connector current aggregation cannot publish an overflow from finite branches", () => {
  const source = "i 0 0 80 0 0 1e308\ni 0 0 80 0 0 1e308\nw 0 0 80 0 0\ng 0 0 0 16 0";
  expect(() => new CircuitSimulation(parseCircuit(source)).step()).toThrow();
});

test.each(["constructor", "toString", "__proto__", "valueOf"])("inherited object property %s is not a valid element type", type => {
  expect(() => parseCircuit(`${type} 0 0 0 0 0`)).toThrow("unsupported element");
});

test.each(["\u0000", "\u0001", "\ufffe", "\uffff"])("rejects text character %s that cannot appear in XML SVG", encoded => {
  expect(() => {
    const circuit = parseCircuit(`x 0 0 80 0 4 16 before${encoded}after`);
    renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  }).toThrow();
});

test("simulation element limits apply to circuits parsed with a larger limit", () => {
  const circuit = parseCircuit("r 0 0 80 0 0 1000\nr 80 0 0 0 0 1000");
  expect(() => new CircuitSimulation(circuit, { maxElements: 1 })).toThrow("element limit");
});

test("positive durations smaller than the default time step still advance", () => {
  const simulation = new CircuitSimulation(parseCircuit(series));
  expect(simulation.advance(1e-16).time).toBe(1e-16);
});

test("parallel RC discharge conserves Kirchhoff current and follows its time constant", () => {
  const circuit = parseCircuit("$ 1 0.000001 10 50 5\nc 0 0 0 80 0 0.000001 5\nr 0 0 0 80 0 1000\ng 0 80 0 96 0");
  const sim = new CircuitSimulation(circuit), initial = sim.step().elements[0]!.voltage;
  const state = sim.advance(0.001);
  expect(state.elements[0]!.voltage).toBeCloseTo(initial / Math.E, 4);
  expect(state.elements[0]!.current + state.elements[1]!.current).toBeCloseTo(0, 12);
});

test("an LC tank tracks its analytical resonance and retains energy", () => {
  const inductance = 0.01, capacitance = 1e-6, initial = 5;
  const circuit = parseCircuit(`$ 1 0.0000001 10 50 5\nc 0 0 0 80 0 ${capacitance} ${initial}\nl 0 0 0 80 0 ${inductance} 0\ng 0 80 0 96 0`);
  const state = new CircuitSimulation(circuit).advance(Math.PI * Math.sqrt(inductance * capacitance));
  expect(state.elements[0]!.voltage).toBeCloseTo(-initial, 4);
  const energy = 0.5 * capacitance * state.elements[0]!.voltage ** 2 + 0.5 * inductance * state.elements[1]!.current ** 2;
  expect(Math.abs(energy / (0.5 * capacitance * initial ** 2) - 1)).toBeLessThan(0.00001);
});

test("RC sinusoidal steady state matches analytical gain and phase", () => {
  const resistance = 1000, capacitance = 1e-7, frequency = 1000, time = 0.003;
  const circuit = parseCircuit(`$ 1 0.0000005 10 50 5\nR 0 0 -32 0 0 1 ${frequency} 1 0\nr 0 0 80 0 0 ${resistance}\nc 80 0 80 80 0 ${capacitance} 0\ng 80 80 80 96 0`);
  const state = new CircuitSimulation(circuit).advance(time);
  const omega = 2 * Math.PI * frequency, ratio = omega * resistance * capacitance;
  const sampledTime = time - circuit.timeStep;
  const expected = (Math.sin(omega * sampledTime) - ratio * Math.cos(omega * sampledTime)) / (1 + ratio ** 2);
  expect(state.elements[2]!.voltage).toBeCloseTo(expected, 5);
});

test("underdamped series RLC decay matches its analytical oscillation", () => {
  const inductance = 0.01, capacitance = 1e-6, resistance = 10, initial = 5, time = 0.001;
  const circuit = parseCircuit(`$ 1 0.0000001 10 50 5\nc 0 0 0 80 0 ${capacitance} ${initial}\nl 0 0 80 0 0 ${inductance} 0\nr 80 0 80 80 0 ${resistance}\nw 0 80 80 80 0\ng 0 80 0 96 0`);
  const sim = new CircuitSimulation(circuit), start = sim.step().elements[0]!;
  const state = sim.advance(time);
  const alpha = resistance / (2 * inductance), omega = Math.sqrt(1 / (inductance * capacitance) - alpha ** 2);
  const expected = Math.exp(-alpha * time) * (start.voltage * Math.cos(omega * time) +
    (alpha * start.voltage + start.current / capacitance) / omega * Math.sin(omega * time));
  expect(state.elements[0]!.voltage).toBeCloseTo(expected, 4);
  expect(state.elements[0]!.current + state.elements[1]!.current).toBeCloseTo(0, 10);
});

test("the backward-Euler component flag preserves its discrete recurrence", () => {
  const step = 1e-5, count = 100, resistance = 1000, capacitance = 1e-6;
  const circuit = parseCircuit(`$ 1 ${step} 10 50 5\nR 0 0 -32 0 0 0 40 5 0\nr 0 0 80 0 0 ${resistance}\nc 80 0 80 80 2 ${capacitance} 0\ng 80 80 80 96 0`);
  const state = new CircuitSimulation(circuit).advance(step * count);
  expect(state.elements[2]!.voltage).toBeCloseTo(5 * (1 - (1 + step / (resistance * capacitance)) ** -count), 10);
});

test("balanced Wheatstone bridge has zero middle-branch current", () => {
  const source = "R 0 0 -32 0 0 0 40 12 0\nr 0 0 80 -80 0 1000\nr 80 -80 160 0 0 2000\nr 0 0 80 80 0 1500\nr 80 80 160 0 0 3000\nr 80 -80 80 80 0 100\ng 160 0 176 0 0";
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[5]!.current).toBeCloseTo(0, 12);
  expect(state.elements[1]!.current).toBeCloseTo(0.004, 12);
  expect(state.elements[3]!.current).toBeCloseTo(12 / 4500, 12);
});

test("a returned snapshot cannot mutate the simulator's next state", () => {
  const circuit = parseCircuit("R 0 0 -32 0 0 0 40 5 0\nr 0 0 80 0 0 1000\nc 80 0 80 80 0 0.000001 0\ng 80 80 80 96 0");
  const simulation = new CircuitSimulation(circuit), control = new CircuitSimulation(circuit);
  const snapshot = simulation.step(); control.step();
  Object.assign(snapshot.elements[2]!, { voltage: 100 });
  (snapshot.elements[2]!.voltages as number[])[0] = 100;
  expect(simulation.step()).toEqual(control.step());
});

test("render limits reject escaped text amplification", () => {
  const circuit = parseCircuit(`x 0 0 80 0 4 16 ${"&".repeat(500)}`);
  expect(() => renderCircuit(circuit, new CircuitSimulation(circuit).snapshot(), { limits: { maxOutputBytes: 1500 } })).toThrow("output byte limit");
});
