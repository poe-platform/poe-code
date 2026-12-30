import { expect, test } from 'vitest';
import { parseXml, type XmlElement } from '@poe-code/xml-ast';
import { CircuitSimulation, parseCircuit, renderCircuit } from './index.js';
import { scopeSpectrum } from './scope-spectrum.js';

const source = (speed = 1, flags = 1024, coupling = 0) => `<cir ts=".000005"><R x="0 0 160 0" wf="1" fr="7812.5" maxv="5" bias="2"/><o en="0" sp="${speed}" f="x${flags.toString(16)}"><p v="0" sc="5" f="${coupling}"/></o></cir>`;
function find(node: XmlElement, attribute: string): XmlElement[] {
  return [...(node.attributes.some(a => a.name === attribute) ? [node] : []), ...node.children.flatMap(n => find(n, attribute))];
}

test('spectrum uses a sine window and preserves relative DC, tone and sidelobe magnitudes', () => {
  const values = Array.from({ length: 1024 }, (_, i) => 3 + 2 * Math.sin(2 * Math.PI * 40 * i / 1024));
  const actual = scopeSpectrum(values);
  expect(actual).toHaveLength(512);
  // Direct Fourier sums are independent of the radix-2 transform.
  for (const k of [0, 1, 2, 39, 40, 41, 100, 511]) {
    let re = 0, im = 0;
    for (let i = 0; i < values.length; i++) {
      const windowed = values[i]! * Math.sin(Math.PI * i / values.length);
      re += windowed * Math.cos(2 * Math.PI * k * i / values.length);
      im -= windowed * Math.sin(2 * Math.PI * k * i / values.length);
    }
    expect(actual[k]).toBeCloseTo(Math.hypot(re, im) / values.length, 12);
  }
  expect(actual[40]! / actual[0]!).toBeCloseTo(1 / 3, 4);
});

test('FFT buckets retain arithmetic means, independently of last values and extrema', () => {
  const circuit = parseCircuit(source(8)), sim = new CircuitSimulation(circuit);
  const measured = Array.from({ length: 19 }, () => sim.step().elements[0]!.voltage);
  const samples = sim.snapshot().scopes![0]!.samples;
  for (let i = 0; i < samples.length; i++) {
    const values = measured.slice(i * 8, i * 8 + 8);
    expect(samples[i]!.average![0]).toBeCloseTo(values.reduce((a, b) => a + b, 0) / values.length, 13);
    expect(samples[i]!.values[0]).toBe(values.at(-1));
  }
  const before = structuredClone(samples);
  sim.advance(.001); sim.reset();
  expect(samples).toEqual(before);
  expect(sim.snapshot().scopes![0]!.samples).toEqual([]);
});

test('AC spectra average the filtered samples in each display window', () => {
  const circuit = parseCircuit(source(4, 1024, 1)), sim = new CircuitSimulation(circuit);
  const states = Array.from({ length: 4 }, () => sim.step());
  for (const size of [256, 512, 1024]) {
    const values = states.map(s => s.scopes![0]!.samples[0]!.coupled![size]!.values[0]!);
    expect(states[3]!.scopes![0]!.samples[0]!.coupled![size]!.average![0]).toBeCloseTo(values.reduce((a, b) => a + b, 0) / 4, 13);
  }
});

test('FFT memory and work accounting includes additional means', () => {
  const c = parseCircuit(source()), sim = new CircuitSimulation(c, { maxScopeSamples: 3 });
  sim.step(); expect(() => sim.step()).toThrow('scope sample limit');
  const ac = new CircuitSimulation(parseCircuit(source(1, 1024, 1)), { maxScopeSamples: 7 });
  expect(() => ac.step()).toThrow('scope sample limit');
});

test.each(['light', 'dark'] as const)('%s spectrum renders the first saved channel with its Nyquist frequency', theme => {
  const circuit = parseCircuit(source(8)), sim = new CircuitSimulation(circuit);
  const svg = renderCircuit(circuit, sim.advance(.02), { theme });
  const paths = find(parseXml(svg), 'data-scope-spectrum');
  expect(paths).toHaveLength(1);
  expect(svg).toContain('12.5 kHz'); expect(svg).toContain('Spectrum');
  expect(svg).not.toContain('data-scope-trace');
  expect(svg).not.toContain('NaN'); expect(svg).not.toContain('style=');
  expect(() => renderCircuit(circuit, sim.snapshot(), { limits: { maxOutputBytes: 5000 } })).toThrow('output byte');
});

test('combined scopes preserve both time waveforms and the spectrum', () => {
  const c = parseCircuit(source(1, 1026)), svg = renderCircuit(c, new CircuitSimulation(c).advance(.003));
  expect(svg).toContain('data-scope-trace="0"'); expect(svg).toContain('data-scope-spectrum="0"');
});

test('log spectra label the relative decibel range and zero input stays finite', () => {
  const c = parseCircuit(source(1, 66560).replace('maxv="5" bias="2"', 'maxv="0"'));
  const svg = renderCircuit(c, new CircuitSimulation(c).advance(.003));
  expect(svg).toContain('−80 dB'); expect(svg).toContain('0 dB');
  expect(svg).not.toContain('NaN'); expect(svg).not.toContain('Infinity');
});

test('empty and incomplete buckets do not invent a spectrum', () => {
  const c = parseCircuit(source(8)), sim = new CircuitSimulation(c);
  expect(renderCircuit(c, sim.snapshot())).not.toContain('data-scope-spectrum');
  expect(renderCircuit(c, sim.step())).not.toContain('data-scope-spectrum');
});
