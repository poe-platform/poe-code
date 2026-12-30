import { expect, test } from 'vitest';
import { parseXml, type XmlElement } from '@poe-code/xml-ast';
import { CircuitSimulation, parseCircuit, renderCircuit } from './index.js';

const source = (brightness: number, red: number, green: number, blue: number, channels = 'xy2br="2" xy2r="3" xy2g="4" xy2b="5"') => `<cir ts=".00001">${[0, .5, brightness, red, green, blue].map((v, i) => `<R x="0 ${i * 48} 64 ${i * 48}" ${i === 0 ? 'wf="4" fr="100" maxv="2"' : `maxv="${v}"`}/>`).join('')}<o en="0" sp="64" f="x2000d3" xy2x="0" xy2y="1" ${channels}>${Array.from({ length: 6 }, (_, i) => `<p e="${i}" v="0" sc="6.4" ms="1" mp="0"/>`).join('')}</o></cir>`;

function traces(node: XmlElement): XmlElement[] {
  return [...(node.attributes.some(a => a.name === 'data-scope-color') ? [node] : []), ...node.children.flatMap(traces)];
}

test.each([
  [5, 5, 2.5, 1, 'rgb(255,127,51)', '1'],
  [2.5, 5, 0, 0, 'rgb(255,0,0)', '0.5'],
  [-2.5, 5, 0, 0, 'rgb(255,0,0)', '0.5'],
  [10, 10, -2, 0, 'rgb(255,0,0)', '1'],
  [5, -2.5, 0, 0, 'rgb(0,0,0)', '1']
] as const)('XY brightness %s and RGB %s/%s/%s preserve independent opacity and color', (brightness, r, g, b, color, opacity) => {
  const c = parseCircuit(source(brightness, r, g, b)), state = new CircuitSimulation(c).advance(.005);
  for (const theme of ['light', 'dark'] as const) {
    const svg = renderCircuit(c, state, { theme }), paths = traces(parseXml(svg));
    expect(paths).toHaveLength(1);
    expect(paths[0]!.attributes.find(a => a.name === 'stroke')?.value).toBe(color);
    expect(paths[0]!.attributes.find(a => a.name === 'stroke-opacity')?.value).toBe(opacity);
    expect(svg).not.toContain('style='); expect(svg).not.toContain('NaN');
  }
});

test.each([
  ['xy2br="2"', 'rgb(255,255,255)'],
  ['xy2br="2" xy2r="3"', 'rgb(255,0,0)'],
  ['xy2g="4"', 'rgb(0,127,0)'],
  ['xy2b="5"', 'rgb(0,0,51)']
])('unselected color channels default correctly (%s)', (channels, color) => {
  const c = parseCircuit(source(5, 5, 2.5, 1, channels)), svg = renderCircuit(c, new CircuitSimulation(c).advance(.005));
  expect(traces(parseXml(svg))[0]!.attributes.find(a => a.name === 'stroke')?.value).toBe(color);
});

test('zero brightness blanks the trace and keeps the moving endpoint', () => {
  const c = parseCircuit(source(0, 5, 0, 0)), svg = renderCircuit(c, new CircuitSimulation(c).advance(.005));
  expect(svg).toContain('data-scope="0"'); expect(svg).toContain('data-scope-xy-point');
  expect(traces(parseXml(svg))).toEqual([]);
});

test('constant-color straight runs coalesce without losing brightness or RGB transitions', () => {
  const constant = parseCircuit(source(5, 5, 0, 0)), sim = new CircuitSimulation(constant, { maxScopeSamples: 12 });
  expect(() => sim.advance(.005)).not.toThrow();
  expect(sim.snapshot().scopes![0]!.samples).toHaveLength(2);
  const c = parseCircuit(source(5, 5, 0, 0).replace('<R x="0 144 64 144" maxv="5"/>', '<R x="0 144 64 144" wf="2" fr="1000" maxv="2.5" bias="2.5"/>'));
  const changing = new CircuitSimulation(c);
  const values = Array.from({ length: 500 }, () => changing.step().elements[3]!.voltage);
  const samples = changing.snapshot().scopes![0]!.samples;
  expect(samples.length).toBeLessThan(40);
  const transitions = values.flatMap((v, i) => i && v !== values[i - 1] ? [i + 1] : []);
  const retained = samples.flatMap((s, i) => i && s.values[3] !== samples[i - 1]!.values[3] ? [Math.round(s.time / c.timeStep)] : []);
  expect(retained).toEqual(transitions);
});
