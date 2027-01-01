import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import ladder from "./scope-scale-floor-ladder.json" with { type: "json" };

// Public API exports after 65,536 steps, including repeated redraws, retain
// these ranges. Boundary controls at 1e-4, just above/below, and 2e-4 confirm
// that automatic halving stops once the range is at or below 1e-4. A saved
// smaller range remains valid. These are steady limits, not redraw timings.
const source = (scale: number, amplitude = 1e-70, manual = false) =>
  `<cir ts=".000005"><R x="160 128 96 128" wf="1" fr="1000" maxv="${amplitude}"/><r x="160 128 288 128" r="1000"/><g x="288 128 320 128"/><o en="1" sp="4" f="x${manual ? "200003" : "3"}"><p v="0" sc="${scale}"${manual ? ' ms="1e-70"' : ""}/><p v="3" sc="${scale / 1000}"${manual ? ' ms="1e-73"' : ""}/></o></cir>`;

test.each([
  [5, "19.1 µV/div", "19.5 µA/div"],
  [1, "15.3 µV/div", "15.6 µA/div"],
  [1e-4, "25 µV/div", "25 nA/div"],
  [1.000001e-4, "12.5 µV/div", "25 nA/div"],
  [.999999e-4, "25 µV/div", "25 nA/div"],
  [2e-4, "25 µV/div", "50 nA/div"],
  [1e-15, "2.50e-16 V/div", "2.50e-19 A/div"],
] as const)("scope scale %s stops shrinking tiny voltage/current signals", (scale, voltage, current) => {
  const circuit = parseCircuit(source(scale)), sim = new CircuitSimulation(circuit);
  for (let step = 0; step < 16; step++) sim.step();
  const state = sim.snapshot(), saved = structuredClone(state);
  for (const theme of ["dark", "light"] as const) {
    const svg = renderCircuit(circuit, state, { theme });
    expect(svg).toContain(`V2 · ${voltage}`);
    expect(svg).toContain(`I2 · ${current}`);
  }
  expect(state).toEqual(saved);
});

test.each(["dark", "light"] as const)("public ladder startup has no magnified output pulse in %s", theme => {
  const circuit = parseCircuit(ladder), sim = new CircuitSimulation(circuit);
  for (let step = 0; step < 128; step++) sim.step();
  const output = sim.snapshot().elements[74]!.voltage;
  expect(Math.abs(output)).toBeGreaterThan(0);
  expect(Math.abs(output)).toBeLessThan(1e-40);
  const scope = parseXml(renderCircuit(circuit, sim.snapshot(), { theme })).children.find(node =>
    node.attributes.some(a => a.name === "data-scope" && a.value === "1"))!;
  const plot = scope.children.find(node => node.name === "svg")!;
  for (const trace of plot.children.filter(node => node.attributes.some(a => a.name === "data-scope-trace"))) {
    const d = trace.attributes.find(a => a.name === "d")!.value;
    expect(d).toContain(" 55L");
    // Every sampled point and its min/max envelope lies on the zero baseline.
    expect(d.split(/[MLHV]/).filter(Boolean).every(segment => {
      const numbers = segment.split(" ").map(Number);
      return numbers.length < 2 || numbers[1] === 55;
    })).toBe(true);
  }
});

test("manual scope sensitivity still displays intentional tiny signals", () => {
  const circuit = parseCircuit(source(5, 1e-70, true)), sim = new CircuitSimulation(circuit);
  for (let step = 0; step < 16; step++) sim.step();
  const svg = renderCircuit(circuit, sim.snapshot());
  expect(svg).toContain("V2 · 1.00e-70 V/div");
  expect(svg).toContain("I2 · 1.00e-73 A/div");
  const scope = parseXml(svg).children.find(node => node.attributes.some(a => a.name === "data-scope"))!;
  const trace = scope.children.find(node => node.name === "svg")!.children.find(node =>
    node.attributes.some(a => a.name === "data-scope-trace"))!;
  expect(trace.attributes.find(a => a.name === "d")!.value.split(/[MLHV]/).some(segment => {
    const numbers = segment.split(" ").map(Number);
    return numbers.length === 2 && numbers[1] !== 55;
  })).toBe(true);
});

test("a tiny saved automatic range still grows for a larger signal", () => {
  const circuit = parseCircuit(source(1e-15, 1)), sim = new CircuitSimulation(circuit);
  for (let step = 0; step < 16; step++) sim.step();
  const svg = renderCircuit(circuit, sim.snapshot());
  expect(svg).not.toContain("NaN");
  expect(svg).not.toContain("Infinity");
  expect(svg).toContain("V2 · 141 mV/div");
});
