import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { parseXml } from "@poe-code/xml-ast";

const source = (flags = 3) => `<cir><R x="160 128 96 128" wf="1" fr="1000" maxv="5"/><r x="160 128 288 128" r="1000"/><g x="288 128 320 128"/><o en="1" sp="4" f="x${flags.toString(16)}" x="Load &amp; output"><p v="0" sc="5"/><p v="3" sc=".005"/></o></cir>`;

test.each(['light', 'dark'] as const)("%s SVG includes sampled voltage/current waveforms and units", theme => {
  const circuit = parseCircuit(source()), sim = new CircuitSimulation(circuit);
  const svg = renderCircuit(circuit, sim.advance(.002), { theme });
  expect(svg).toContain('data-scope="0"');
  expect(svg).toContain('data-scope-trace="0"');
  expect(svg).toContain('data-scope-trace="1"');
  expect(svg).toContain('Load &amp; output');
  expect(svg).toContain('V/div'); expect(svg).toContain('mA/div');
  expect(svg).not.toContain('style='); expect(svg).not.toContain('<style');
  expect(svg).not.toContain('NaN');
});

test.each([[1, 1, 0], [2, 0, 1]])("scope flags %s preserve selected quantities", (flags, shown, hidden) => {
  const circuit = parseCircuit(source(flags)), sim = new CircuitSimulation(circuit);
  const svg = renderCircuit(circuit, sim.advance(.001));
  expect(svg).toContain(`data-scope-trace="${shown}"`);
  expect(svg).not.toContain(`data-scope-trace="${hidden}"`);
});

test("scope labels and manual scales are escaped and bounded like the schematic", () => {
  const circuit = parseCircuit('<cir><R x="0 0 64 0" maxv="5"/><o en="0" sp="1" f="x200002" x="&lt;script&gt;"><p v="0" sc="5" ms=".5" mp="0"/></o></cir>');
  const state = new CircuitSimulation(circuit).advance(.0001), svg = renderCircuit(circuit, state);
  expect(svg).toContain('&lt;script&gt;'); expect(svg).not.toContain('<script>');
  expect(svg).toContain('500 mV/div');
  expect(() => renderCircuit(circuit, state, { limits: { maxOutputBytes: 2000 } })).toThrow('output byte');
});

test("an unsampled saved scope shows zero voltage and current history", () => {
  const circuit = parseCircuit(source()), svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg).toContain('data-scope="0"');
  expect(svg).toContain('data-scope-trace="0" d="M0 55H336"');
  expect(svg).toContain('data-scope-trace="1" d="M0 55H336"');
});

test("three saved scope columns have readable width without making the schematic a tall thumbnail", () => {
  const circuit = parseCircuit('<cir><R x="0 0 64 0" maxv="5"/>' + [0, 1, 2].map(position => `<o en="0" p="${position}" f="x2"><p v="0" sc="5"/></o>`).join('') + '</cir>');
  const svg = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step()));
  const panels = svg.children.filter(node => node.attributes.some(a => a.name === 'data-scope')).map(node => new Map(node.children[0]!.attributes.map(a => [a.name, a.value])));
  expect(panels).toHaveLength(3);
  expect(new Set(panels.map(panel => panel.get('y'))).size).toBe(1);
  expect(panels.every(panel => Number(panel.get('width')) >= 280)).toBe(true);
});

test("voltage traces in one scope share an automatic scale so amplitudes stay comparable", () => {
  const circuit = parseCircuit('<cir><R x="0 0 64 0" maxv="1"/><R x="0 64 64 64" maxv="5"/><o en="0" f="x2"><p v="0" sc="5"/><p e="1" v="0" sc="5"/></o></cir>');
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).advance(.001));
  expect(svg).toContain('V1 · 1.25 V/div');
  expect(svg).toContain('V2 · 1.25 V/div');
});

test("AC-coupled scopes remain visible and identify their coupling", () => {
  const circuit = parseCircuit('<cir><R x="0 0 64 0" maxv="5"/><o en="0" sp="1" f="x2"><p v="0" sc="5" f="1"/></o></cir>');
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).advance(.001));
  expect(svg).toContain('data-scope="0"');
  expect(svg).toContain('data-scope-trace="0"');
  expect(svg).toContain('max 0 V');
  expect(svg).toContain('V1 AC');
});
