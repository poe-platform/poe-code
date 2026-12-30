import { expect, test } from "vitest";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

const source = (extra = '', flags = 'c2') => `<cir ts=".00001"><R x="0 0 64 0" wf="1" fr="1000" maxv="2"/><R x="0 64 64 64" wf="1" fr="1000" maxv="3" phaseShift="1.5707963267948966"/><o en="0" sp="64" f="x${flags}" ${extra}><p v="0" sc="5" ms="1" mp="0"/><p e="1" v="0" sc="5" ms="2" mp="0"/></o></cir>`;

function find(node: XmlElement, attribute: string): XmlElement | undefined {
  if (node.attributes.some(a => a.name === attribute)) return node;
  for (const child of node.children) { const found = find(child, attribute); if (found) return found; }
  return undefined;
}

test("XY scopes retain every integration interval regardless of time-plot speed", () => {
  const c = parseCircuit(source()), sim = new CircuitSimulation(c);
  const states = Array.from({ length: 100 }, () => sim.step());
  const samples = sim.snapshot().scopes![0]!.samples;
  expect(samples).toHaveLength(100);
  for (let i = 0; i < 100; i++) expect(samples[i]!.values).toEqual(states[i]!.elements.map(e => e.voltage));
  expect(samples[25]!.values[0]).toBeCloseTo(2, 12);
  expect(samples[25]!.values[1]).toBeCloseTo(0, 12);
});

test("XY history is bounded, and old snapshots survive rollover and reset", () => {
  const c = parseCircuit(source()), sim = new CircuitSimulation(c, { maxScopeSamples: 32768 });
  sim.advance(.003);
  const early = sim.snapshot(), copy = structuredClone(early);
  const final = sim.advance(.17), samples = final.scopes![0]!.samples;
  expect(samples).toHaveLength(16384);
  expect(samples.at(-1)!.time).toBeCloseTo(final.time, 12);
  expect(samples[0]!.start).toBeCloseTo(final.time - 16384 * c.timeStep, 10);
  sim.reset();
  expect(early).toEqual(copy);
  expect(sim.snapshot().scopes![0]!.samples).toEqual([]);
});

test("XY samples charge the shared limit even before a saved time bucket completes", () => {
  const sim = new CircuitSimulation(parseCircuit(source()), { maxScopeSamples: 2 });
  sim.step(); expect(() => sim.step()).toThrow('scope sample limit');
});

test.each(['light', 'dark'] as const)("%s XY rendering plots the selected X and Y quantities", theme => {
  const c = parseCircuit(source()), sim = new CircuitSimulation(c);
  const svg = renderCircuit(c, sim.advance(.001), { theme });
  const root = parseXml(svg), trace = find(root, 'data-scope-xy');
  expect(trace).toBeDefined();
  expect(svg).toContain('X · V1'); expect(svg).toContain('Y · V2');
  expect(svg).not.toContain('style='); expect(svg).not.toContain('NaN');
  const path = trace!.attributes.find(a => a.name === 'd')!.value;
  expect(path.split('L')).toHaveLength(100);
  const point = find(root, 'data-scope-xy-point')!;
  expect(Number(point.attributes.find(a => a.name === 'cx')!.value)).toBeLessThan(168);
  expect(Number(point.attributes.find(a => a.name === 'cy')!.value)).toBeLessThan(20);
});

test("XY channels ignore time-domain voltage/current visibility and honor explicit selection", () => {
  const c = parseCircuit(source('xy2x="1" xy2y="0"', 'c0'));
  const svg = renderCircuit(c, new CircuitSimulation(c).advance(.001));
  expect(svg).toContain('data-scope-xy');
  expect(svg).toContain('X · V2'); expect(svg).toContain('Y · V1');
});

test("manual XY scales use square divisions and saved positions", () => {
  const c = parseCircuit(source('', '2000d2').replace('wf="1" fr="1000" maxv="2"', 'maxv="2"').replace('wf="1" fr="1000" maxv="3"', 'maxv="3"'));
  const svg = renderCircuit(c, new CircuitSimulation(c).step());
  const point = find(parseXml(svg), 'data-scope-xy-point')!;
  // Plot width336, height160: X=2V at1V/div, Y=3V at2V/div.
  expect(Number(point.attributes.find(a => a.name === 'cx')!.value)).toBe(208);
  expect(Number(point.attributes.find(a => a.name === 'cy')!.value)).toBe(50);
  expect(svg).toContain('X · V1 · 1 V/div');
  expect(svg).toContain('Y · V2 · 2 V/div');
});

test.each(['', 'xy2x="-1" xy2y="-1"', 'xy2x="9"'])('empty or unavailable XY channels produce no invented trace (%s)', extra => {
  const c = parseCircuit(source(extra)), sim = new CircuitSimulation(c);
  const state = extra ? sim.step() : sim.snapshot();
  const svg = renderCircuit(c, state);
  expect(svg).toContain('data-scope="0"');
  expect(svg).not.toContain('data-scope-xy='); expect(svg).not.toContain('NaN');
});

test("zero-valued XY axes stay centered", () => {
  const c = parseCircuit(source().replaceAll('wf="1" fr="1000"', 'wf="0"').replace('maxv="2"', 'maxv="0"').replace('maxv="3"', 'maxv="0"'));
  const point = find(parseXml(renderCircuit(c, new CircuitSimulation(c).step())), 'data-scope-xy-point')!;
  expect(Number(point.attributes.find(a => a.name === 'cx')!.value)).toBe(168);
  expect(Number(point.attributes.find(a => a.name === 'cy')!.value)).toBe(80);
});

test("nearly collinear XY intervals preserve the long trajectory without retaining redundant vertices", () => {
  const c = parseCircuit(source().replaceAll('fr="1000"', 'fr="50"'));
  const sim = new CircuitSimulation(c);
  const state = sim.advance(.3), samples = state.scopes![0]!.samples;
  expect(samples.length).toBeLessThan(16384);
  expect(samples[0]!.start).toBe(0);
  expect(samples.at(-1)!.time).toBeCloseTo(.3, 12);
  for (const sample of samples) {
    expect(sample.values[0]).toBeCloseTo(2 * Math.sin(2 * Math.PI * 50 * (sample.time - c.timeStep)), 9);
    expect(sample.values[1]).toBeCloseTo(3 * Math.cos(2 * Math.PI * 50 * (sample.time - c.timeStep)), 9);
  }
});

test("coalescing a straight XY line preserves snapshots and does not consume extra samples", () => {
  const c = parseCircuit(source().replaceAll('wf="1" fr="1000"', 'wf="0"'));
  const sim = new CircuitSimulation(c, { maxScopeSamples: 4 });
  sim.step(); const early = sim.step(), copy = structuredClone(early);
  expect(() => sim.advance(.002)).not.toThrow();
  expect(early).toEqual(copy);
  expect(sim.snapshot().scopes![0]!.samples).toHaveLength(2);
});
