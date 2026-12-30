import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

test.each([["bus", "bus", 5], ["bus", "Bus", 0], ["bus", " bus ", 0], ["", "", 5]])(
  "labeled nodes connect exact names %s / %s", (first, second, voltage) => {
    const circuit = parseCircuit(`<cir><R x="100 100 100 60" maxv="5"/><ln x="100 100 60 100" te="${first}"/><ln x="300 100 340 100" te="${second}"/><r x="300 100 300 180" r="1000"/><g x="300 180 300 212"/></cir>`);
    const state = new CircuitSimulation(circuit).step();
    expect(elementPins(circuit.elements[1]!)).toEqual([[100, 100]]);
    expect(state.elements[1]!.voltage).toBe(5);
    expect(state.elements[2]!.voltage).toBe(voltage);
    expect(state.elements[1]!.currents[0]).toBeCloseTo(voltage / 1000, 12);
    expect(state.elements[2]!.currents[0]).toBeCloseTo(-voltage / 1000, 12);
    expect(state.elements[3]!.current).toBe(voltage / 1000);
  }
);

test("labeled nodes carry branch currents through wires and multiple remote loads", () => {
  const circuit = parseCircuit('<cir><R x="0 0 -40 0" maxv="5"/><w x="0 0 80 0"/><ln x="80 0 120 0" te="bus"/><ln x="0 100 -40 100" te="bus"/><r x="0 100 80 100" r="1000"/><g x="80 100 80 132"/><ln x="0 200 -40 200" te="bus"/><r x="0 200 80 200" r="2000"/><g x="80 200 80 232"/></cir>');
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[1]!.current).toBeCloseTo(.0075, 12);
  expect(state.elements[2]!.current).toBeCloseTo(.0075, 12);
  expect(state.elements[3]!.current).toBeCloseTo(-.005, 12);
  expect(state.elements[6]!.current).toBeCloseTo(-.0025, 12);
  expect(state.elements[0]!.current).toBeCloseTo(-.0075, 12);
});

test("label names cannot collide with the internal ground identifier or physical coordinates", () => {
  for (const name of ["ground", "0,0", "__proto__"])
    expect(new CircuitSimulation(parseCircuit(`<cir><R x="0 0 -40 0" maxv="5"/><ln x="0 0 0 40" te="${name}"/></cir>`)).step().elements[1]!.voltage).toBe(5);
});

test("label text is escaped and kept with hide-values", () => {
  const name = 'a &lt; b &amp; &quot;signal&quot;';
  const circuit = parseCircuit(`<cir f="17"><ln x="0 0 -80 0" f="4" te="${name}"/></cir>`);
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
  expect(svg).toContain('a &lt; b &amp; &quot;signal&quot;');
  expect(svg).not.toContain('a < b');
});

test("labeled node endpoints are decoration and do not connect to wires", () => {
  const circuit = parseCircuit('<cir><R x="0 0 -40 0" maxv="5"/><ln x="0 0 80 0" te="signal"/><r x="80 0 80 80" r="1000"/><g x="80 80 80 112"/></cir>');
  expect(new CircuitSimulation(circuit).step().elements[2]!.current).toBe(0);
});

test("active-low label names keep their slash for connectivity and display an overbar", () => {
  const circuit = parseCircuit('<cir><ln x="0 0 80 0" te="/RESET"/></cir>');
  expect(circuit.elements[0]!.label).toBe("/RESET");
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
  expect(svg).toContain('text-decoration="overline">RESET</text>');
  expect(svg).not.toContain('>/RESET</text>');
});

test("legacy 207 labels join remote nets without connecting their drawing endpoints", () => {
  const circuit = parseCircuit(`207 160 128 224 128 0 difference
r 80 128 160 128 0 1000000
R 80 128 32 128 0 0 40 5
R 224 128 256 128 0 0 40 2
207 160 240 224 240 0 difference
r 160 240 160 320 0 1000000
g 160 320 160 352 0`);
  const state = new CircuitSimulation(circuit).step();
  expect(elementPins(circuit.elements[0]!)).toEqual([[160, 128]]);
  expect(state.elements[0]!.voltages).toEqual([2.5]);
  expect(state.elements[4]!.voltages).toEqual([2.5]);
  expect(state.elements[3]!.voltage).toBe(2);
  expect(state.elements[5]!.current).toBeCloseTo(2.5e-6, 12);
  expect(renderCircuit(circuit, state)).toContain('>difference</text>');
});
