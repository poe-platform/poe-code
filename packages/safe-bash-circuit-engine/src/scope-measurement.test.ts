import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import { scopeMeasurement } from "./scope-measurement.js";

// Public scope screenshots and terminal probes establish these signs and units.
test.each([
  ['R', '<R x="160 128 96 128" maxv="5"/>', 5, .005, -.025],
  ['r', '<r x="160 128 288 128" r="1000"/>', 5, .005, .025],
  ['w', '<w x="160 128 224 128"/>', 5, .005, 0],
  ['g', '<g x="288 128 320 128"/>', 0, .005, 0]
])("%s scopes distinguish voltage, current and absorbed power", (kind, first, voltage, current, power) => {
  const body = kind === 'w' ? '<R x="160 128 96 128" maxv="5"/><r x="224 128 288 128" r="1000"/><g x="288 128 320 128"/>'
    : `${kind === 'R' ? '' : '<R x="160 128 96 128" maxv="5"/>'}${kind === 'r' ? '' : '<r x="160 128 288 128" r="1000"/>'}${kind === 'g' ? '' : '<g x="288 128 320 128"/>'}`;
  const circuit = parseCircuit(`<cir>${first}${body}</cir>`), state = new CircuitSimulation(circuit).step().elements[0]!;
  for (const [code, value, unit] of [[0, voltage, 'V'], [2, voltage, 'V'], [3, current, 'A'], [6, voltage, 'V'], [7, power, 'W']] as const) {
    const reading = scopeMeasurement(circuit.elements[0]!, state, code);
    expect(reading.unit).toBe(unit); expect(reading.value).toBeCloseTo(Number(value), 12);
  }
});

test("two-terminal source scopes use source polarity while power remains negative", () => {
  const circuit = parseCircuit('<cir><v x="160 128 160 240" wf="0" maxv="5"/><r x="160 240 288 240" r="1000"/><g x="288 240 320 240"/><g x="160 128 128 128"/></cir>');
  const state = new CircuitSimulation(circuit).step().elements[0]!;
  expect(state.voltage).toBe(-5);
  expect(scopeMeasurement(circuit.elements[0]!, state, 0)).toEqual({ value: 5, unit: 'V' });
  expect(scopeMeasurement(circuit.elements[0]!, state, 3).value).toBeCloseTo(.005, 12);
  expect(scopeMeasurement(circuit.elements[0]!, state, 7).value).toBeCloseTo(-.025, 12);
});

test("op-amp voltage scope measures output minus positive input", () => {
  const circuit = parseCircuit('<cir><a x="160 128 240 128"/><g x="160 112 128 112"/><R x="160 144 128 144" maxv="1"/><r x="240 128 320 128" r="1000"/><g x="320 128 352 128"/></cir>');
  const state = new CircuitSimulation(circuit).step().elements[0]!;
  expect(scopeMeasurement(circuit.elements[0]!, state, 0).value).toBeCloseTo(14.000099985, 10);
  expect(scopeMeasurement(circuit.elements[0]!, state, 3).value).toBeCloseTo(-.015000099985, 12);
  expect(scopeMeasurement(circuit.elements[0]!, state, 7).value).toBeCloseTo(-.22500299956, 10);
});

test("BJT scope codes select base/collector/emitter currents and junction voltages", () => {
  const circuit = parseCircuit('<cir><t x="160 160 256 160" pn="1"/><R x="160 160 112 160" maxv=".65"/><R x="256 144 304 144" maxv="2"/><g x="256 176 304 176"/></cir>');
  const state = new CircuitSimulation(circuit).step().elements[0]!;
  const expected = [[0, 'V'], [state.currents[0], 'A'], [state.currents[1], 'A'], [state.currents[2], 'A'], [.65, 'V'], [-1.35, 'V'], [2, 'V'], [.65 * state.currents[0]! + 2 * state.currents[1]!, 'W']] as const;
  expected.forEach(([value, unit], code) => {
    const reading = scopeMeasurement(circuit.elements[0]!, state, code);
    expect(reading.value).toBeCloseTo(value!, 12); expect(reading.unit).toBe(unit);
  });
});

test.each([false, true])("MOSFET scopes preserve signed drain-source voltage and current: reversed=%s", reverse => {
  const circuit = parseCircuit(`<cir><f x="160 160 256 160"/><R x="160 160 112 160" maxv="4"/><R x="256 144 304 144" maxv="${reverse ? 0 : 2}"/><R x="256 176 304 176" maxv="${reverse ? 2 : 0}"/></cir>`);
  const state = new CircuitSimulation(circuit).step().elements[0]!, element = circuit.elements[0]!;
  expect(scopeMeasurement(element, state, 0).value).toBe(reverse ? -2 : 2);
  expect(scopeMeasurement(element, state, 3).value).toBeCloseTo(reverse ? -.06 : .06, 12);
  expect(scopeMeasurement(element, state, 7).value).toBeCloseTo(.12, 12);
});

test("memristor code 2 measures its current resistance", () => {
  const circuit = parseCircuit('<cir><m x="160 128 288 128"/><R x="160 128 96 128" maxv="1"/><g x="288 128 320 128"/></cir>');
  const sim = new CircuitSimulation(circuit), state = sim.advance(.005).elements[0]!;
  expect(scopeMeasurement(circuit.elements[0]!, state, 2)).toEqual({ value: state.resistance, unit: 'Ω' });
});

test("logic-input scope power follows its displayed delivered-current convention", () => {
  const circuit = parseCircuit('<cir><L x="160 128 96 128" p="1"/><r x="160 128 288 128" r="1000"/><g x="288 128 320 128"/></cir>');
  const state = new CircuitSimulation(circuit).step().elements[0]!;
  expect(scopeMeasurement(circuit.elements[0]!, state, 3).value).toBeCloseTo(.005, 12);
  expect(scopeMeasurement(circuit.elements[0]!, state, 7).value).toBeCloseTo(.025, 12);
});
