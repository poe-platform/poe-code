import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Measured through the live simulator's public terminal/current API.
// The three-terminal P model ties its body to physical drain, so both
// polarities have a body diode from physical source to physical drain.
test.each([32, 33])("MOSFET flags %s retain body-diode terminal current separately from channel current", flags => {
  for (const [voltage, total] of [[-.8, -.8921275055352081], [-.5, -.0027025747392811564], [.8, .0000001794352489843108]]) {
    const circuit = parseCircuit(`f 240 240 320 240 ${flags} 1.5 .02
R 240 240 208 208 0 0 40 ${flags & 1 ? 5 : -5} 0
R 320 256 352 288 0 0 40 0 0
R 320 224 352 256 0 0 40 ${voltage} 0`);
    const state = new CircuitSimulation(circuit).step(), fet = state.elements[0]!;
    expect(fet.current).toBeCloseTo(voltage! * 1e-8, 12);
    expect(fet.currents[2]).toBeCloseTo(total!, 10);
    expect(fet.currents[1]).toBeCloseTo(-total!, 10);
    expect(state.elements[3]!.current).toBeCloseTo(-total!, 10);
  }
});

test.each([96, 97])("MOSFET flags %s expose the body pin and both polarity-correct junctions", flags => {
  const polarity = flags & 1 ? -1 : 1;
  const circuit = parseCircuit(`f 240 240 320 240 ${flags} 1.5 .02
R 240 240 208 208 0 0 40 ${-5 * polarity} 0
R 320 256 352 288 0 0 40 0 0
R 320 224 352 256 0 0 40 0 0
R 320 240 400 240 0 0 40 ${.8 * polarity} 0`);
  expect(elementPins(circuit.elements[0]!)).toEqual([[240, 240], [320, 256], [320, 224], [320, 240]]);
  const state = new CircuitSimulation(circuit).step(), fet = state.elements[0]!;
  expect(fet.voltages[3]).toBeCloseTo(.8 * polarity, 12);
  expect(fet.current).toBeCloseTo(0, 12);
  expect(fet.currents[1]).toBeCloseTo(-.892127497535208 * polarity, 10);
  expect(fet.currents[2]).toBeCloseTo(-.892127497535208 * polarity, 10);
  expect(fet.currents[3]).toBeCloseTo(1.784254995070416 * polarity, 10);
  expect(fet.currents.reduce((sum, v) => sum + v, 0)).toBeCloseTo(0, 12);
  expect(renderCircuit(circuit, state)).toContain('data-kind="mosfet"');
});

test.each([[96, 1.035856503650366], [97, 2.964143496349634]])("unconnected body for flags %s settles through its junctions", (flags, body) => {
  const circuit = parseCircuit(`f 240 240 320 240 ${flags} 1.5 .02
R 240 240 208 208 0 0 40 4 0
R 320 256 352 288 0 0 40 1 0
R 320 224 352 256 0 0 40 3 0`);
  expect(new CircuitSimulation(circuit).step().elements[0]!.voltages[3]).toBeCloseTo(body!, 8);
});

test.each([["default", 3], ["default-body", 4]])("XML %s model preserves %s terminals and default channel parameters", (model, count) => {
  const circuit = parseCircuit(`<cir><f x="240 240 320 240" mo="${model}"/></cir>`);
  expect(elementPins(circuit.elements[0]!)).toHaveLength(count);
  expect(circuit.elements[0]!.params).toEqual([1.5, .02]);
  expect(circuit.elements[0]!.flags & 32).toBe(32);
});

test.each([96, 97])("four-terminal flags %s draw the separate body lead", flags => {
  const circuit = parseCircuit(`f 0 0 80 0 ${flags} 1.5 .02`);
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg).toContain('d="M40 0H80"');
  expect(svg).not.toContain('H53V16');
});
