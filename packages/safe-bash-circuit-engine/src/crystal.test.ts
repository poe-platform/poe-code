import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

const source = (flags: number, saved = "", attributes = 'pc=".00001" sc=".000001" in=".1" r="10"') => `<cir ts=".0001"><R x="100 100 60 100" maxv="5"/><r x="100 100 100 180" r="100"/><cr x="100 180 100 260" f="${flags}" ${attributes}>${saved}</cr><g x="100 260 100 292"/></cir>`;

test.each([0, 2])("crystal companion network matches live Falstad independently of display flags %s", flags => {
  const circuit = parseCircuit(source(flags)), sim = new CircuitSimulation(circuit);
  for (let reset = 0; reset < 2; reset++) {
    expect(sim.step().elements[2]!.voltage).toBeCloseTo(.2375463912772873, 12);
    expect(sim.step().elements[2]!.voltage).toBeCloseTo(.6879365146610127, 12);
    const state = sim.advance(.0048).elements[2]!;
    expect(state.voltage).toBeCloseTo(4.877585540126142, 11);
    expect(state.current).toBeCloseTo(.0012241445987385292, 12);
    expect(state.currents[0]).toBeCloseTo(state.current, 12);
    expect(state.currents[1]).toBeCloseTo(-state.current, 12);
    sim.reset();
  }
});

test("crystal restores nested capacitor voltages and inductor current", () => {
  const saved = '<l i=".01" ix="2"/><c vd="2" ix="1"/><c vd="1" ix="0"/>';
  const circuit = parseCircuit(source(3, saved)), sim = new CircuitSimulation(circuit);
  expect(circuit.elements[2]!.params).toEqual([.00001, .000001, .1, 10, 1, 2, .01]);
  for (let reset = 0; reset < 2; reset++) {
    expect(sim.snapshot().elements[2]!.voltage).toBe(1);
    expect(sim.step().elements[2]!.voltage).toBeCloseTo(1.1462391369493556, 12);
    expect(sim.advance(.0049).elements[2]!.voltage).toBeCloseTo(5.070957586235975, 11);
    sim.reset();
  }
  expect(renderCircuit(circuit, sim.snapshot())).toContain("503 Hz");
});

test("crystal default electrical parameters match live Falstad", () => {
  const circuit = parseCircuit(source(0, "", ""));
  expect(circuit.elements[2]!.params).toEqual([2.87e-11, 1e-13, .0025, 6.4, 0, 0, 0]);
  expect(new CircuitSimulation(circuit).advance(.005).elements[2]!.voltage).toBeCloseTo(5.000286361893229, 11);
});

test.each([0, 100])("crystal agrees with its discrete equivalent under a %s ohm source load", resistance => {
  const supply = '<R x="0 0 -40 0" maxv="5"/>' + (resistance ? `<r x="0 0 0 80" r="${resistance}"/>` : '<w x="0 0 0 80"/>');
  const ground = '<g x="80 80 80 112"/>';
  const crystal = new CircuitSimulation(parseCircuit(`<cir ts=".0001">${supply}<cr x="0 80 80 80" pc=".00001" sc=".000001" in=".1" r="10"><c vd="1" ix="0"/><c vd="2" ix="1"/><l i=".01" ix="2"/></cr>${ground}</cir>`));
  const discrete = new CircuitSimulation(parseCircuit(`<cir ts=".0001">${supply}<c x="0 80 80 80" c=".00001" vd="1"/><c x="0 80 0 160" c=".000001" vd="2" sr="1"/><l x="0 160 80 160" l=".1" i=".01"/><r x="80 160 80 80" r="10"/>${ground}</cir>`));
  for (let step = 0; step < 50; step++) {
    const actual = crystal.step(), expected = discrete.step();
    expect(actual.elements[2]!.voltage).toBeCloseTo(expected.elements[2]!.voltage, 11);
    expect(actual.elements[2]!.current).toBeCloseTo(expected.elements[2]!.current + expected.elements[3]!.current, 11);
  }
});

test.each([
  '<c vd="1" ix="0"/><c vd="2" ix="0"/>', '<c vd="1" ix="2"/>',
  '<c vd="1" ix="0" unknown="2"/>', '<c vd="1" ix="0"><l/></c>',
  '<c vd="NaN" ix="0"/>', '<c vd="1" ix="3"/>', '<l i="1"/>',
  '<z:c xmlns:z="urn:unknown" vd="1" ix="0"/>'
])("crystal rejects unknown or invalid nested state: %s", saved => {
  expect(() => parseCircuit(source(0, saved))).toThrow();
});

test.each(['pc="0"', 'sc="-1"', 'in="0"', 'r="0"', 'r="-1"'])("crystal rejects nonpositive electrical values: %s", attributes => {
  expect(() => parseCircuit(source(0, "", attributes))).toThrow();
});
