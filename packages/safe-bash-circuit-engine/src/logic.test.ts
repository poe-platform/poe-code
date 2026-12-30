import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

for (const [type, operation] of [
  ["150", (a: boolean, b: boolean) => a && b], ["151", (a: boolean, b: boolean) => !(a && b)],
  ["152", (a: boolean, b: boolean) => a || b], ["153", (a: boolean, b: boolean) => !(a || b)],
  ["154", (a: boolean, b: boolean) => a !== b]
] as const) {
  test.each([[false, false], [false, true], [true, false], [true, true]])(`gate ${type} truth table %s %s`, (a, b) => {
    const source = `${type} 100 100 200 100 0 2 0\nL 100 84 68 84 0 ${a ? 1 : 0} false 5 0\nL 100 116 68 116 0 ${b ? 1 : 0} false 5 0\nM 200 100 232 100 0 2.5`;
    const state = new CircuitSimulation(parseCircuit(source)).advance(.00001);
    expect(state.elements[3]!.voltage).toBeCloseTo(operation(a, b) ? 5 : 0, 8);
  });
}

test.each([
  ["150", "2 5 5", 0], ["151", "2 5 5", 5], ["152", "2 5 5", 0],
  ["153", "2 5 5", 5], ["154", "2 5 5", 0],
  ["I", ".5 5", 5], ["182", ".5 1.66 3.33 5 0", 0], ["183", ".5 1.66 3.33 5 0", 5]
])("isolated gate %s gives each floating input a reference", (type, params, output) => {
  // Public simulator probes: isolated input terminals remain at zero;
  // their ideal outputs retain the saved first interval and then propagate.
  const sim = new CircuitSimulation(parseCircuit(`${type} 80 128 160 128 0 ${params}`));
  for (let run = 0; run < 2; run++) {
    const first = sim.step().elements[0]!;
    expect(first.voltages.slice(0, -1)).toEqual(Array(first.voltages.length - 1).fill(0));
    expect(first.voltages.at(-1)).toBe(type === "182" ? 0 : 5);
    expect(sim.step().elements[0]!.voltages.at(-1)).toBe(output);
    sim.reset();
  }
});

test("inverter chains propagate one stage per timestep and retain load currents", () => {
  const source = "L 0 0 -32 0 0 0 false 5 0\nI 0 0 100 0 0 0.5\nI 100 0 200 0 0 0.5\nr 100 0 100 80 0 1000\ng 100 80 100 96 0\nM 200 0 232 0 0 2.5";
  const sim = new CircuitSimulation(parseCircuit(source)), state = sim.step();
  expect(state.elements[3]!.current).toBeCloseTo(0.005, 8);
  // Live Falstad starts both outputs high, then propagates the first stage.
  expect(state.elements[5]!.voltage).toBeCloseTo(5, 8);
  expect(sim.step().elements[5]!.voltage).toBeCloseTo(0, 8);
});

test.each([
  ["true", 0], ["false", 5], ["0", 0], ["1", 5]
])("logic input position %s matches the public simulator's %s V", (position, voltage) => {
  // Legacy records from xor.txt use switch booleans; newer records use logic levels.
  const circuit = parseCircuit(`L 128 144 64 144 0 ${position} false`);
  expect(new CircuitSimulation(circuit).step().elements[0]!.voltage).toBe(voltage);
});

test("555 output-feedback oscillator permits an unused discharge terminal", () => {
  const source = "165 176 96 192 96 4 0\nR 304 128 336 128 0 0 40 5 0\nw 176 192 176 224 0\nr 176 224 304 160 0 1000\nc 176 224 176 288 0 0.000001 0\ng 176 288 176 304 0\ng 272 256 272 272 0\nw 240 64 304 128 0";
  expect(new CircuitSimulation(parseCircuit(source)).advance(0.002).elements[0]!.voltage).toBeGreaterThanOrEqual(0);
});

test("555 astable changes state at one-third/two-thirds supply and oscillates", () => {
  // A clean-room astable using the public 165 pin coordinate format.
  const source = "$ 1 0.00001 10 50 5\n165 176 96 192 96 6 0\nR 304 128 336 128 0 0 40 5 0\nr 304 128 112 128 0 1000\nr 112 128 112 192 0 1000\nw 112 128 176 128 0\nw 112 192 176 192 0\nw 112 192 112 224 0\nw 112 224 176 224 0\nc 112 224 112 288 0 0.000001 0\ng 112 288 112 304 0\nw 272 256 272 288 0\ng 272 288 272 304 0\nO 304 160 352 160 0\nw 240 64 304 128 0";
  const sim = new CircuitSimulation(parseCircuit(source));
  const edges: number[] = []; let high = false;
  for (let i = 0; i < 1500; i++) {
    const state = sim.step(), next = state.elements[12]!.voltage > 2.5;
    if (next && !high) edges.push(state.time);
    high = next;
    expect(state.elements[8]!.voltage).toBeGreaterThanOrEqual(-0.01);
    expect(state.elements[8]!.voltage).toBeLessThan(3.5);
  }
  expect(edges.length).toBeGreaterThan(4);
  const period = edges.at(-1)! - edges.at(-2)!;
  expect(Math.abs(period - Math.log(2) * 3000 * 1e-6)).toBeLessThan(0.0001);
});

test("decade counter advances one-hot on clock edges and resets", () => {
  const source = "$ 1 0.00001 10 50 5\n163 160 272 208 272 0 10 5 0 0 0 0 0 0 0 0 0\nR 160 304 112 304 0 2 100 2.5 2.5\nL 480 336 480 368 0 1 false 5 0";
  const sim = new CircuitSimulation(parseCircuit(source));
  const first = sim.step().elements[0]!.voltages.slice(2);
  expect(first.filter(v => v > 2.5)).toHaveLength(1);
  const initial = first.findIndex(v => v > 2.5);
  // Include the interval sampling the rising edge, clear of rounding at 10 ms.
  const later = sim.advance(0.01002).elements[0]!.voltages.slice(2);
  expect(later.filter(v => v > 2.5)).toHaveLength(1);
  expect(later.findIndex(v => v > 2.5)).toBe((initial + 1) % 10);
  const reset = new CircuitSimulation(parseCircuit(source.replace("0 1 false 5 0", "0 0 false 5 0"))).advance(0.02).elements[0]!.voltages.slice(2);
  expect(reset[0]).toBe(5);
  expect(reset.slice(1)).toEqual(Array(9).fill(0));
});

test("555 control pin supplies its divider voltage and changes comparator thresholds", () => {
  const source = "165 176 96 192 96 0 0\nR 240 64 208 64 0 0 40 5 0\nR 176 192 144 192 0 0 40 1.2 0\nR 176 224 144 224 0 0 40 0 0";
  const normal = new CircuitSimulation(parseCircuit(source)).advance(.00001).elements[0]!;
  expect(normal.voltages[4]).toBeCloseTo(3.333222225925803, 10);
  expect(normal.voltage).toBeCloseTo(4.999999950000001, 10);
  const controlled = new CircuitSimulation(parseCircuit(`${source}\nR 240 256 208 256 0 0 40 2 0`)).step().elements[0]!;
  expect(controlled.voltages[4]).toBe(2);
  expect(controlled.voltage).toBe(0);
  expect(controlled.currents[3]).toBeCloseTo(3 / 5000, 9);
  expect(controlled.currents[4]).toBeCloseTo(2 / 10000 - 3 / 5000, 9);
});

test.each([[2, 0], [7, 5]])("555 reset at %s V gives %s V relative to its ground pin", (reset, output) => {
  const source = `165 176 96 192 96 6 0
R 240 64 208 64 0 0 40 7 0
R 272 256 272 288 0 0 40 2 0
R 304 128 336 128 0 0 40 ${reset} 0
R 176 192 144 192 0 0 40 3 0
R 176 224 144 224 0 0 40 2 0`;
  const state = new CircuitSimulation(parseCircuit(source)).advance(.00001).elements[0]!;
  // The otherwise unconnected output has a 100 MΩ reference to global ground.
  expect(state.voltage).toBeCloseTo((2 + output) / (1 + 1e-8) - 2, 10);
  expect(state.voltages[5]).toBeCloseTo((2 + output) / (1 + 1e-8), 10);
  expect(state.currents.reduce((sum, current) => sum + current, 0)).toBeCloseTo(0, 10);
});

test("saved NAND latch outputs select the initial stable state after load and reset", () => {
  // Electrical records from the public nandff.txt example, unchanged.
  const source = `151 256 160 368 160 0 2 0.0
151 256 288 368 288 0 2 5.0
w 368 160 368 192 0
w 368 192 256 256 0
w 368 288 368 256 0
w 368 256 256 192 0
w 256 192 256 176 0
w 256 256 256 272 0
L 256 304 176 304 0 false true 5.0 0.0
L 256 144 176 144 0 false true 5.0 0.0
M 368 160 448 160 0 2.5
M 368 288 448 288 0 2.5`;
  const sim = new CircuitSimulation(parseCircuit(source));
  for (let reset = 0; reset < 2; reset++) {
    for (let step = 0; step < 5; step++) {
      const state = sim.step();
      expect(state.elements[10]!.voltage).toBe(0);
      expect(state.elements[11]!.voltage).toBe(5);
    }
    sim.reset();
  }
});

test.each([0, 5])("ring counter preserves saved count at a high clock and gates edges with CE=%s", enable => {
  const source = `$ 1 0.00001 10 50 5
163 160 272 208 272 2 10 0 0 0 0 0 0 0 0 5 0
R 480 336 480 368 0 0 40 5 0
R 160 304 112 304 0 2 100 2.5 2.5 0 0.5
R 224 336 224 368 0 0 40 ${enable} 0`;
  const sim = new CircuitSimulation(parseCircuit(source));
  expect(sim.advance(0.001).elements[0]!.voltages.slice(2, 12).findIndex(v => v > 2.5)).toBe(8);
  expect(sim.advance(0.005).elements[0]!.voltages.slice(2, 12).findIndex(v => v > 2.5)).toBe(8);
  expect(sim.advance(0.005).elements[0]!.voltages.slice(2, 12).findIndex(v => v > 2.5)).toBe(enable ? 8 : 9);
  sim.reset();
  expect(sim.advance(0.001).elements[0]!.voltages.slice(2, 12).findIndex(v => v > 2.5)).toBe(8);
});

test("an initially high combinational clock does not create a synthetic edge", () => {
  const source = `163 160 272 208 272 0 10 0 0 0 0 0 0 0 0 5 0
R 480 336 480 368 0 0 40 5 0
I 80 304 160 304 0 0.5 5
R 80 304 48 304 0 0 40 0 0`;
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[0]!.voltages.slice(2).findIndex(v => v > 2.5)).toBe(8);
});
