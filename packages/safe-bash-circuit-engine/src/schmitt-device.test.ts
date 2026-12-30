import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

const ramp = `<cir ts=".0001"><InvertingSchmitt x="160 128 240 128" lt="1" ut="3" lon="7" loff="-2"/>
<R x="160 128 112 128" wf="3" fr="100" maxv="2.5" bias="2.5"/><r x="240 128 240 208" r="1000"/><g x="240 208 240 240"/></cir>`;

test("Schmitt input hysteresis retains the measured ramp transitions", () => {
  const circuit = parseCircuit(ramp), sim = new CircuitSimulation(circuit), edges: number[][] = [];
  let last = NaN;
  for (let step = 1; step <= 300; step++) {
    const state = sim.step().elements[0]!;
    if (state.voltage !== last) { edges.push([step, state.voltage]); last = state.voltage; }
    expect(state.currents[0]).toBe(0);
    expect(state.current).toBeCloseTo(-state.voltage / 1000, 12);
  }
  expect(edges).toEqual([[1, 7], [33, -2], [92, 7], [133, -2], [193, 7], [233, -2], [293, 7]]);
  const before = sim.snapshot(); sim.reset();
  for (let i = 0; i < 300; i++) sim.step();
  expect(sim.snapshot()).toEqual(before);
  expect(renderCircuit(circuit, before)).toContain('data-kind="schmitt"');
});

test.each([182, 183])("legacy Schmitt %i preserves the initial state inside hysteresis", type => {
  const circuit = parseCircuit(`${type} 160 128 240 128 0 .5 -.1 .1
R 160 128 112 128 0 0 40 0
r 240 128 240 208 0 1000
g 240 208 240 240 0`);
  const sim = new CircuitSimulation(circuit);
  for (let i = 0; i < 5; i++) expect(sim.step().elements[0]!.voltage).toBe(type === 182 ? 5 : 0);
});

test.each([-1, 0, 1.66, 2, 3.33, 5])("Schmitt startup and strict upper threshold at %s V", input => {
  const sim = new CircuitSimulation(parseCircuit(`<cir><InvertingSchmitt x="160 128 240 128"/>
<R x="160 128 112 128" maxv="${input}"/><r x="240 128 240 208" r="1000"/><g x="240 208 240 240"/></cir>`));
  expect(sim.step().elements[0]!.voltage).toBe(5);
  expect(sim.step().elements[0]!.voltage).toBe(input > 3.33 ? 0 : 5);
});

test("Schmitt slew rate limits each completed interval from a zero initial output", () => {
  const sim = new CircuitSimulation(parseCircuit(`<cir ts="1e-9"><InvertingSchmitt x="160 128 240 128" slr=".5" lon="7" loff="-2"/>
<R x="160 128 112 128" wf="2" fr="10000000" maxv="2.5" bias="2.5"/><r x="240 128 240 208" r="1000"/><g x="240 208 240 240"/></cir>`));
  const first = Array.from({ length: 6 }, () => sim.step().elements[0]!.voltage);
  expect(first).toEqual([.5, 0, -.5, -1, -1.5, -2]);
  for (let i = 6; i < 51; i++) sim.step();
  expect(sim.step().elements[0]!.voltage).toBe(-1.5);
  for (let i = 52; i < 69; i++) sim.step();
  expect(sim.snapshot().elements[0]!.voltage).toBe(7);
});

test.each(['lt="3" ut="1"', 'slr="-1"', 'lon="0" loff="5"'])("invalid Schmitt parameters fail: %s", attributes => {
  expect(() => parseCircuit(`<cir><InvertingSchmitt x="0 0 80 0" ${attributes}/></cir>`)).toThrow(/Schmitt/);
});


test("loaded Schmitt outputs do not draw current dots on their high-impedance inputs", () => {
  const circuit = parseCircuit(ramp), sim = new CircuitSimulation(circuit);
  const svg = renderCircuit(circuit, sim.step(), { theme: "light" });
  const gate = svg.slice(svg.indexOf('data-kind="schmitt"'), svg.indexOf('</g>', svg.indexOf('data-kind="schmitt"')));
  expect(gate).not.toContain('fill="#2563eb" stroke="none"');
});
