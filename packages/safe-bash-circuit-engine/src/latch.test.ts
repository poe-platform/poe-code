import { expect, test } from 'vitest';
import { CircuitSimulation, parseCircuit, renderCircuit } from './index.js';
import { elementPins } from './geometry.js';

const source = (flags: number, clock = 'wf="2" fr="12500" maxv="2.5" bias="2.5"', reset = 0) => `<cir ts=".000005"><Latch x="160 128 224 128" f="${flags}" bi="2" v2="5"/><R x="160 160 96 160" wf="2" fr="20000" maxv="2.5" bias="2.5"/><R x="160 128 96 128" maxv="5"/><R x="160 192 96 192" ${clock}/>${flags & 8 ? `<R x="160 224 96 224" maxv="${reset}"/>` : ''}<r x="256 160 352 160" r="1000"/><g x="352 160 384 160"/><r x="256 128 352 128" r="1000"/><g x="352 128 384 128"/></cir>`;

test('legacy latch saved outputs require flag 2; XML stores indexed output voltages', () => {
  const legacy = (flag: number) => parseCircuit(`$ 1 .000005 10 50 5 50\n168 160 128 224 128 ${flag} 4 5 0 5 0`);
  expect(legacy(0).elements[0]!.params).toEqual([4, 0, 0, 0, 0]);
  expect(legacy(2).elements[0]!.params).toEqual([4, 5, 0, 5, 0]);
  expect(parseCircuit('<cir><Latch x="160 128 224 128" bi="4" v4="5" v6="5"/></cir>').elements[0]!.params).toEqual([4, 5, 0, 5, 0]);
});

test.each([0, 1, 1024, 2048, 3073, 8])('latch flag %s keeps LSB-first terminals, load and reset in the measured positions', flags => {
  const c = parseCircuit(`<cir><Latch x="160 128 224 128" f="${flags}" bi="4"/></cir>`), s = flags & 1 ? 16 : 32, rows = flags & 8 ? 5 : 4;
  const at = (col: number, row: number) => [160 + (flags & 1024 ? 3 - col : col) * s, 128 + (flags & 2048 ? rows - row : row) * s];
  expect(elementPins(c.elements[0]!)).toEqual([...Array.from({ length: 4 }, (_, i) => at(0, 3 - i)), ...Array.from({ length: 4 }, (_, i) => at(3, 3 - i)), at(0, 4), ...(flags & 8 ? [at(0, 5)] : [])]);
});

test.each([0, 4, 8, 12])('latch mode %s samples the completed interval, once per timestep', flags => {
  const c = parseCircuit(source(flags)), sim = new CircuitSimulation(c);
  let outputs = [5, 0], previous: readonly number[] | undefined, wasHigh = true;
  for (let step = 0; step < 64; step++) {
    if (previous) {
      const high = previous[4]! > 2.5;
      if (high && (flags & 4 || !wasHigh)) outputs = previous.slice(0, 2).map(v => v > 2.5 ? 5 : 0);
      if (flags & 8 && previous[5]! > 2.5) outputs = [0, 0];
      wasHigh = high;
    }
    const state = sim.step().elements[0]!;
    expect(state.voltages.slice(2, 4)).toEqual(outputs);
    expect(state.currents.slice(0, 2)).toEqual([0, 0]);
    expect(state.currents[4]).toBe(0);
    for (let bit = 0; bit < 2; bit++) expect(state.currents[bit + 2]).toBeCloseTo(-outputs[bit]! / 1000, 12);
    previous = state.voltages;
  }
});

test('a high load clock on import preserves saved state until a fresh edge', () => {
  const sim = new CircuitSimulation(parseCircuit(source(0, 'maxv="5"')));
  for (let i = 0; i < 32; i++) expect(sim.step().elements[0]!.voltages.slice(2, 4)).toEqual([5, 0]);
});

test.each([8, 12])('reset takes priority over mode %s load after the saved initial interval', flags => {
  const sim = new CircuitSimulation(parseCircuit(source(flags, 'maxv="5"', 5)));
  expect(sim.step().elements[0]!.voltages.slice(2, 4)).toEqual([5, 0]);
  expect(sim.step().elements[0]!.voltages.slice(2, 4)).toEqual([0, 0]);
});

test('transparent load uses a strict 2.5 V threshold and survives nonlinear iterations', () => {
  const c = parseCircuit('<cir ts=".000005"><Latch x="160 128 224 128" bi="1" f="4"/><R x="160 128 96 128" maxv="2.5"/><R x="160 160 96 160" maxv="5"/><r x="256 128 352 128" r="1000"/><d x="352 128 352 192"/><g x="352 192 352 224"/></cir>'), sim = new CircuitSimulation(c);
  expect(sim.step().elements[0]!.voltages[1]).toBe(0); expect(sim.step().elements[0]!.voltages[1]).toBe(0);
  const high = new CircuitSimulation(parseCircuit(source(4).replace('wf="2" fr="20000" maxv="2.5" bias="2.5"', 'maxv="2.50001"')));
  high.step(); expect(high.step().elements[0]!.voltages.slice(2, 4)).toEqual([5, 5]);
});

test('32-bit saved latch words retain their highest bit and reset reproducibly', () => {
  const sim = new CircuitSimulation(parseCircuit('<cir><Latch x="0 0 64 0" bi="32" v63="5"/></cir>'));
  const state = sim.step();
  expect(state.elements[0]!.voltages.slice(32, 64)).toEqual([...Array<number>(31).fill(0), 5]);
  sim.step(); sim.reset(); expect(sim.step()).toEqual(state);
});

test.each([0, 33, 2.5])('rejects unsupported latch width %s', bits => {
  expect(() => parseCircuit(`<cir><Latch x="0 0 64 0" bi="${bits}"/></cir>`)).toThrow('latch bit count');
});

test('unknown latch flags and bus attributes fail explicitly', () => {
  expect(() => parseCircuit('<cir><Latch x="0 0 64 0" f="16"/></cir>')).toThrow('latch flags');
  expect(() => parseCircuit('<cir><Latch x="0 0 64 0" bo="1"/></cir>')).toThrow('latch bus mode');
});

test.each([0, 4, 8, 12])('latch mode %s renders all pins and its load/reset labels', flags => {
  const c = parseCircuit(source(flags));
  for (const theme of ['light', 'dark'] as const) {
    const svg = renderCircuit(c, new CircuitSimulation(c).step(), { theme });
    expect(svg).toContain('>I0</text>'); expect(svg).toContain('>O1</text>');
    if (flags & 4) expect(svg).toContain('>Ld</text>');
    if (flags & 8) expect(svg).toContain('>R</text>');
    expect(svg).not.toContain('undefined'); expect(svg).not.toContain('NaN'); expect(svg).not.toContain('style=');
  }
});
