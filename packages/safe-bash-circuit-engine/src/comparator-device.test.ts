import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Loaded terminal measurements from the live open-collector Comparator.
test.each([[0, .1923076919378698], [2.5, 4.999999750000012], [5, 4.999999750000012]])(
  "comparator plus input %s produces the measured loaded output", (plus, output) => {
    const circuit = parseCircuit(`<cir><Comparator x="160 128 240 128" f="0"/>
<R x="160 112 112 112" maxv="2.5"/><R x="160 144 112 144" maxv="${plus}"/>
<r x="240 128 320 128" r="1000"/><R x="320 128 368 128" maxv="10"/>
<r x="240 128 240 208" r="1000"/><g x="240 208 240 240"/></cir>`);
    const sim = new CircuitSimulation(circuit);
    for (let step = 0; step < 4; step++) {
      const state = sim.step().elements[0]!;
      expect(state.voltages).toHaveLength(3);
      expect(state.voltages[0]).toBe(2.5);
      expect(state.voltages[1]).toBe(plus);
      expect(state.voltage).toBeCloseTo(output, 10);
      expect(state.currents.slice(0, 2)).toEqual([0, 0]);
      expect(state.currents[2]).toBeCloseTo((10 - 2 * output) / 1000, 10);
    }
    expect(renderCircuit(circuit, sim.snapshot())).toContain('data-kind="comparator"');
  }
);

test.each([0, 1, 2, 3, 4, 5, 6, 7])("comparator flag %s preserves full-size terminals and flag-4 input swap", flags => {
  const circuit = parseCircuit(`<cir><Comparator x="160 128 240 128" f="${flags}"/></cir>`);
  expect(elementPins(circuit.elements[0]!)).toEqual(flags & 4
    ? [[160, 144], [160, 112], [240, 128]] : [[160, 112], [160, 144], [240, 128]]);
  for (const voltage of new CircuitSimulation(circuit).step().elements[0]!.voltages) expect(voltage).toBeCloseTo(0, 12);
});

test("comparator retains the measured small-signal control threshold and propagation", () => {
  const circuit = parseCircuit('<cir><Comparator x="160 128 240 128"/><R x="160 112 112 112" maxv="2.5001"/><R x="160 144 112 144" maxv="2.5"/><r x="240 128 320 128" r="1000"/><R x="320 128 368 128" maxv="10"/></cir>');
  const sim = new CircuitSimulation(circuit);
  expect(sim.step().elements[0]!.voltage).toBeCloseTo(9.9999990000001, 10);
  expect(sim.step().elements[0]!.voltage).toBeCloseTo(.1960784309880815, 10);
  const state = sim.step(); sim.reset();
  sim.step(); sim.step();
  expect(sim.step()).toEqual(state);
});

test.each([-.1, 0, .1])("comparator saved amplifier bias %s retains the measured startup transient", saved => {
  const circuit = parseCircuit(`<cir><Comparator x="160 128 240 128"><a ix="0" vd="${saved}"/></Comparator><R x="160 112 112 112" maxv="2.5"/><R x="160 144 112 144" maxv="2.5"/><r x="240 128 320 128" r="1000"/><R x="320 128 368 128" maxv="10"/></cir>`);
  const sim = new CircuitSimulation(circuit);
  for (let step = 1; step <= 5; step++)
    expect(sim.step().elements[0]!.voltage).toBeCloseTo(saved > 0 && step === 2 ? .1960784309880815 : 9.9999990000001, 10);
});

test.each([[160, 208], [160, 48]])("vertical comparator ending at %s,%s retains input polarity", (x, y) => {
  const circuit = parseCircuit(`<cir><Comparator x="160 128 ${x} ${y}"/></cir>`);
  expect(elementPins(circuit.elements[0]!)).toEqual([[176, 128], [144, 128], [x, y]]);
});

test("comparator internal amplifier is included in the node limit", () => {
  expect(() => new CircuitSimulation(parseCircuit('<cir><Comparator x="160 128 240 128"/></cir>'), { maxNodes: 3 })).toThrow(/node limit/);
});

test.each(['<a ix="1" vd="0"/>', '<a ix="0" vd="NaN"/>', '<a ix="0" ma="50"/>', '<r ix="0" r="1000"/>'])("unsupported comparator state fails: %s", state => {
  expect(() => parseCircuit(`<cir><Comparator x="160 128 240 128">${state}</Comparator></cir>`)).toThrow();
});
