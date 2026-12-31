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
  // Import starts with zero current history. Once the first step settles it,
  // compare a full time constant with the continuous charging solution.
  const initial = sim.step().elements[2]!.voltage;
  const state = sim.advance(0.001);
  expect(state.time).toBeCloseTo(0.00101, 12);
  expect(state.elements[2]!.voltage).toBeCloseTo(5 - (5 - initial) / Math.E, 4);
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

test("successive animation advances do not take a zero-length step after roundoff", () => {
  const sim = new CircuitSimulation(parseCircuit(divider));
  // Frame times from the unchanged public common-emitter amplifier comparison.
  for (const target of [0.0032099999999999533, 0.006359999999999825, 0.009494999999999698,
    0.01241499999999958, 0.015554999999999451, 0.01870500000000039, 0.021855000000001356]) {
    const state = sim.advance(target - sim.snapshot().time);
    expect(state.time).toBeCloseTo(target, 14);
    expect(state.elements[1]!.voltage).toBeCloseTo(5, 12);
  }
});

test.each([
  [0.705, 0.75, 0.5, 0.7025], [1.2975, 1.5, 1.25, 1.2975], [3.3, 5, 0, 3.3],
  [-7.89, -6, -9, -7.89], [0.72, 0.77, -1, 0.7168999999999999]
])("variable rails preserve the live slider resolution: %s", (saved, max, min, expected) => {
  for (const source of [
    `172 100 100 60 100 0 6 ${saved} ${max} ${min} 0 0.5 Voltage`,
    `<cir><VarRail x="100 100 60 100" wf="7" fr="${saved}" maxv="${max}" bias="${min}" st="Voltage"/></cir>`
  ]) {
    const sim = new CircuitSimulation(parseCircuit(source));
    expect(sim.step().elements[0]!.voltage).toBeCloseTo(expected, 12);
    expect(sim.advance(0.0001).elements[0]!.voltage).toBeCloseTo(expected, 12);
  }
});

test("XML variable rails clamp their slider while legacy dumps preserve out-of-range saved positions", () => {
  expect(new CircuitSimulation(parseCircuit("172 0 0 -32 0 0 6 8 5 0 0 0.5 Voltage")).step().elements[0]!.voltage).toBe(8);
  expect(new CircuitSimulation(parseCircuit('<cir><VarRail x="0 0 -32 0" wf="7" fr="8" maxv="5"/></cir>')).step().elements[0]!.voltage).toBe(5);
});

test("the unchanged public NPN example uses its saved base and collector controls", () => {
  const circuit = parseCircuit(`$ 1 5.0E-6 10.812258501325767 43 2.0 50
172 240 240 208 240 0 6 0.705 0.75 0.5 0.0 0.5 Base Voltage
w 352 256 352 304 1
w 352 224 352 176 1
172 352 176 352 144 0 6 2.0 2.0 0.0 0.0 0.5 Collector Voltage
g 352 304 352 320 0
t 304 240 352 240 0 1 -4.295 0.7049999999999998 100.0
w 240 240 304 240 1`);
  const state = new CircuitSimulation(circuit).step();
  [0.7025, 2, 0].forEach((voltage, pin) => expect(state.elements[5]!.voltages[pin]).toBeCloseTo(voltage, 12));
  expect(state.elements[5]!.currents[1]).toBeCloseTo(0.06245237343380517, 12);
});

test("differential probes measure both terminals without loading either rail", () => {
  const source = "R 192 208 128 208 0 0 40 5 0\nR 192 256 128 256 0 0 40 2 0\np 192 208 192 256 0";
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[2]!.voltages).toEqual([5, 2]);
  expect(state.elements[2]!.voltage).toBe(3);
  expect(state.elements[2]!.currents).toHaveLength(2);
  for (const current of state.elements[2]!.currents) expect(Math.abs(current)).toBe(0);
});

test("independent floating RC loops retain their own branch physics", () => {
  // The three unchanged loops in the public capmultcaps.txt example.
  const loops = [
    "v 176 96 176 32 0 1 80.0 5.0 0.0\nr 176 32 336 32 0 200.0\nc 336 32 336 96 0 7.999999999999999E-5 -0.5102063628995691\nw 176 96 336 96 0",
    "v 176 192 176 128 0 1 80.0 5.0 0.0\nr 176 128 336 128 0 200.0\nw 176 192 336 192 0\nc 336 128 336 192 0 1.0E-5 -3.485547023514335",
    "v 176 288 176 224 0 1 80.0 5.0 0.0\nw 176 288 336 288 0\nc 336 224 336 288 0 1.0E-6 -3.321428082201859\nr 176 224 336 224 0 200.0"
  ];
  const separate = loops.map(source => new CircuitSimulation(parseCircuit(source)));
  const combined = new CircuitSimulation(parseCircuit(loops.join("\n")));
  for (let step = 0; step < 40; step++) {
    const actual = combined.step();
    for (const [loop, simulation] of separate.entries()) {
      for (const [index, expected] of simulation.step().elements.entries()) {
        expect(actual.elements[loop * 4 + index]!.voltage).toBeCloseTo(expected.voltage, 9);
        expect(actual.elements[loop * 4 + index]!.current).toBeCloseTo(expected.current, 9);
      }
    }
  }
});

test("a grounded circuit can coexist with a floating voltage-source loop", () => {
  const source = `${divider}\nv 200 80 200 0 0 0 40 6 0\nr 200 0 200 80 0 2000`;
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements.at(-1)!.current).toBeCloseTo(0.003, 10);
  expect(state.elements[1]!.current).toBeCloseTo(0.005, 10);
});

test("floating references do not conceal conflicting voltage sources", () => {
  const source = "v 200 80 200 0 0 0 40 6 0\nv 200 80 200 0 0 0 40 7 0";
  expect(() => new CircuitSimulation(parseCircuit(`${divider}\n${source}`)).step()).toThrow("singular");
});

test("an open current source is disabled without changing a separate voltage divider", () => {
  const state = new CircuitSimulation(parseCircuit(`${divider}\ni 200 80 200 0 0 0.01`)).step();
  expect(state.elements[1]!.current).toBeCloseTo(.005, 12);
  expect(state.elements.at(-1)!.current).toBe(0);
  expect(state.elements.at(-1)!.voltages).toEqual([0, 0]);
});

test.each(["2 1 80 5 0", "2 1 80 5 0 0 0.5", "2 1 80 5 0 0.3 0.5"])("legacy voltage flags preserve the cosine phase: %s", fields => {
  // Public indmultind.txt uses flag 2 rather than an explicit phase field.
  const circuit = parseCircuit(`v 224 144 224 80 ${fields}\nr 224 80 224 144 0 100`);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.voltage).toBeCloseTo(-5 * Math.cos(2 * Math.PI * 80 * (state.time - circuit.timeStep)), 10);
});

// Black-box imported RC/RL states after two 1 ms steps in the live simulator.
// Trapezoidal integration starts with the serialized voltage/current and zero
// complementary history, including its first half interval.
test.each([
  ["c", "0 .00001 10", 8.616780045351472, -0.008616780045351463],
  ["c", "2 .00001 10", 8.264462809917356, -0.008264462809917356],
  ["l", "0 10 .01", -8.616780045351476, 0.008616780045351475],
  ["l", "2 10 .01", -8.264462809917354, 0.008264462809917356]
])("%s imports integration history for flags/values %s", (type, fields, voltage, current) => {
  const sim = new CircuitSimulation(parseCircuit(`$ 1 .001 .01 50 5
r 0 0 100 0 0 1000
${type} 0 0 100 0 ${fields}
g 100 0 100 32 0`));
  for (let reset = 0; reset < 2; reset++) {
    const state = sim.advance(.002);
    // Omitted Reset defaults are .001 V for capacitors and zero for inductors.
    const scale = reset ? type === "l" ? 0 : .001 / 10 : 1;
    expect(state.elements[1]!.voltage).toBeCloseTo(voltage! * scale, 10);
    expect(state.elements[1]!.current).toBeCloseTo(current! * scale, 12);
    sim.reset();
  }
});
