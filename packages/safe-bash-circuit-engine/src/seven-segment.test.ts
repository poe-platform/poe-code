import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

const patterns = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f, 0x77, 0x7c, 0x39, 0x5e, 0x79, 0x71];

// Measured by loading each output with 1 kΩ and sweeping all four input rails.
test.each(patterns.map((mask, value) => ({ mask, value })))("seven-segment decoder drives hexadecimal $value", ({ mask, value }) => {
  const inputs = Array.from({ length: 4 }, (_, bit) => `<R x="160 ${128 + bit * 32} 128 ${128 + bit * 32}" maxv="${value & (8 >> bit) ? 5 : 0}"/>`).join('');
  const loads = Array.from({ length: 7 }, (_, bit) => `<r x="288 ${128 + bit * 32} 336 ${128 + bit * 32}" r="1000"/><g x="336 ${128 + bit * 32} 352 ${128 + bit * 32}"/>`).join('');
  const circuit = parseCircuit(`<cir><SevenSegDecoder x="160 128 240 128" sgt="0"/>${inputs}${loads}</cir>`), sim = new CircuitSimulation(circuit);
  for (let run = 0; run < 2; run++) {
    expect(sim.step().elements[0]!.voltages.slice(0, 7)).toEqual(Array(7).fill(0));
    const state = sim.step(), decoder = state.elements[0]!;
    expect(decoder.current).toBe(0);
    for (let pin = 0; pin < 7; pin++) {
      const voltage = mask & (1 << pin) ? 5 : 0;
      expect(decoder.voltages[pin]).toBe(voltage);
      expect(decoder.currents[pin]).toBeCloseTo(-voltage / 1000, 12);
      expect(state.elements[5 + pin * 2]!.current).toBeCloseTo(voltage / 1000, 12);
    }
    expect(decoder.currents.slice(7)).toEqual([0, 0, 0, 0]);
    sim.reset();
  }
});

test("display starts dark before sampling saved gate output, including after reset", () => {
  const sim = new CircuitSimulation(parseCircuit('157 160 128 240 128 0 7 0 0\n150 80 128 160 128 0 2 5 5\ng 80 112 48 112 0\ng 80 144 48 144 0'));
  for (let run = 0; run < 2; run++) {
    const first = sim.step().elements[0]!;
    expect(first.voltages[0]).toBe(5);
    expect(first.displayValue).toBe(0);
    expect(sim.step().elements[0]!.displayValue).toBe(1);
    expect(sim.step().elements[0]!.displayValue).toBe(0);
    sim.reset();
  }
});

test.each([2.5, 2.50001])("display and decoder sample the strict threshold at %s V", voltage => {
  const source = `<cir><ssd x="160 128 240 128"/><SevenSegDecoder x="400 128 480 128"/><R x="160 128 128 128" maxv="${voltage}"/><R x="400 128 368 128" maxv="${voltage}"/></cir>`;
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  expect(sim.step().elements[0]!.displayValue).toBe(0);
  const state = sim.step();
  expect(state.elements[0]!.displayValue).toBe(voltage > 2.5 ? 1 : 0);
  expect(state.elements[1]!.voltages.slice(0, 7)).toEqual(Array.from({ length: 7 }, (_, pin) => pin === 6 && voltage === 2.5 ? 0 : 5));
  for (const current of state.elements[0]!.currents) expect(current).toBeCloseTo(0, 12);
});

test.each([0, 1, 1024, 2048, 3072])("seven-segment display and decoder preserve pin layout at flags %s", flags => {
  const s = flags & 1 ? 16 : 32;
  for (const extra of [0, 1]) {
    const source = `157 160 128 240 128 ${flags} 7 ${extra} 0`;
    const points = [[0, 0], [0, 1], [0, 2], [0, 3], ...(extra ? [[6, 0], [6, 1], [6, 2], [6, 3]] : [[2, 4], [3, 4], [4, 4]])];
    const expected = points.map(([column, row]) => [160 + (flags & 1024 ? (extra ? 6 : 5) - column! : column!) * s, 128 + (flags & 2048 ? 3 - row! : row!) * s]);
    expect(elementPins(parseCircuit(source).elements[0]!)).toEqual(expected);
    expect(elementPins(parseCircuit(`<cir><ssd x="160 128 240 128" f="${flags}" ba="7" ex="${extra}"/></cir>`).elements[0]!)).toEqual(expected);
  }
  const decoder = parseCircuit(`<cir><SevenSegDecoder x="160 128 240 128" f="${flags}"/></cir>`).elements[0]!;
  const points = [...Array.from({ length: 7 }, (_, i) => [4, i]), ...Array.from({ length: 4 }, (_, i) => [0, i])];
  expect(elementPins(decoder)).toEqual(points.map(([column, row]) => [160 + (flags & 1024 ? 4 - column! : column!) * s, 128 + (flags & 2048 ? 6 - row! : row!) * s]));
});

test("decimal point is an independent eighth input", () => {
  const circuit = parseCircuit('157 160 128 240 128 0 7 1 0\nR 352 224 384 224 0 0 40 5');
  const sim = new CircuitSimulation(circuit); sim.step();
  const state = sim.step();
  expect(state.elements[0]!.displayValue).toBe(128);
  expect(state.elements[1]!.current).toBe(0);
  expect(renderCircuit(circuit, state)).toContain('data-segment="dp"');
});

test("display renders individual sampled segments and obeys output bounds", () => {
  const circuit = parseCircuit('157 160 128 240 128 0 7 0 0\nR 160 128 128 128 0 0 40 5');
  const sim = new CircuitSimulation(circuit);sim.step();
  const state = sim.step(), svg = renderCircuit(circuit, state);
  for (const label of 'abcdefg') expect(svg).toContain(`data-segment="${label}"`);
  expect(svg).not.toContain('style=');
  expect(() => renderCircuit(circuit, state, { limits: { maxOutputBytes: 100 } })).toThrow('output byte');
});

test("decoder outputs count against the matrix budget", () => {
  expect(() => new CircuitSimulation(parseCircuit('<cir><SevenSegDecoder x="0 0 80 0"/></cir>'), { maxMatrixSize: 12 })).toThrow('matrix size');
});

test.each(['<ssd x="0 0 80 0" ba="14"/>', '<ssd x="0 0 80 0" di="2"/>', '<ssd x="0 0 80 0" ex="2"/>', '<SevenSegDecoder x="0 0 80 0" sgt="1"/>', '<SevenSegDecoder x="0 0 80 0" bi="8"/>'])("unsupported segment modes are explicit: %s", element => {
  expect(() => parseCircuit(`<cir>${element}</cir>`)).toThrow('segment');
});
