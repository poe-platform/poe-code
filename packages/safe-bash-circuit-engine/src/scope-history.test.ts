import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import { ScopeHistory } from "./scope-history.js";

const source = (speed: number) => `<cir ts=".000005"><R x="160 128 96 128" wf="1" fr="10000" maxv="5"/><r x="160 128 288 128" r="1000"/><g x="288 128 320 128"/><o en="1" sp="${speed}" f="x3"><p v="0" sc="5"/><p v="3" sc=".005"/></o></cir>`;

test("scope history retains every interval's extrema at the saved sampling speed", () => {
  const sim = new CircuitSimulation(parseCircuit(source(4)));
  const values = Array.from({ length: 7 }, () => sim.step().elements[1]!.voltage);
  const samples = sim.snapshot().scopes![0]!.samples;
  expect(samples).toHaveLength(2);
  for (let bin = 0; bin < 2; bin++) {
    const group = values.slice(bin * 4, bin * 4 + 4), sample = samples[bin]!;
    expect(sample.minimum[0]).toBe(Math.min(...group));
    expect(sample.maximum[0]).toBe(Math.max(...group));
    expect(sample.values[0]).toBe(group.at(-1));
    expect(sample.minimum[1]).toBeCloseTo(Math.min(...group) / 1000, 12);
    expect(sample.maximum[1]).toBeCloseTo(Math.max(...group) / 1000, 12);
  }
  expect(samples[0]!.start).toBe(0);
  expect(samples[0]!.time).toBeCloseTo(4 * .000005, 14);
  expect(samples[1]!.time).toBeCloseTo(7 * .000005, 14);
});

test("old snapshots retain their own scope samples across later solves and reset", () => {
  const sim = new CircuitSimulation(parseCircuit(source(4)));
  const early = sim.step();
  const expected = structuredClone(early);
  sim.advance(.01); sim.reset(); sim.advance(.0001);
  expect(early).toEqual(expected);
  sim.reset();
  expect(sim.snapshot().scopes![0]!.samples).toEqual([]);
  expect(sim.step()).toEqual(early);
});

test("scope snapshots do not copy history for every solve inside advance", () => {
  const circuit = parseCircuit(source(8));
  const batch = new CircuitSimulation(circuit), single = new CircuitSimulation(circuit);
  const result = batch.advance(circuit.timeStep * 29);
  for (let step = 0; step < 29; step++) single.step();
  expect(result.scopes).toEqual(single.snapshot().scopes);
  expect(result.scopes![0]!.samples).toHaveLength(4);
});

test("scope history rolls over after 1024 buckets and charges every retained channel", () => {
  const sim = new CircuitSimulation(parseCircuit(source(1)), { maxScopeSamples: 2048 });
  const state = sim.advance(.000005 * 1100), samples = state.scopes![0]!.samples;
  expect(samples).toHaveLength(1024);
  expect(samples[0]!.start).toBeCloseTo(76 * .000005, 12);
  expect(samples.at(-1)!.time).toBeCloseTo(state.time, 12);
  const limited = new CircuitSimulation(parseCircuit(source(1)), { maxScopeSamples: 3 });
  limited.step();
  expect(() => limited.step()).toThrow('scope sample limit');
});

test("partial intervals retain their actual time and failed solves add no scope samples", () => {
  const sim = new CircuitSimulation(parseCircuit(source(4)), { maxSteps: 1 });
  sim.advance(.000002);
  const before = sim.snapshot();
  expect(before.scopes![0]!.samples[0]!.time).toBe(.000002);
  expect(() => sim.step()).toThrow('step limit');
  expect(sim.snapshot()).toEqual(before);
});

test("circuits without saved scopes do not allocate history", () => {
  const circuit = parseCircuit('<cir><r x="0 0 100 0"/></cir>');
  expect(new CircuitSimulation(circuit).step().scopes).toBeUndefined();
});

test("AC coupling removes the initial DC level and follows the measured startup and decay", () => {
  const circuit = parseCircuit('<cir><R x="0 0 64 0"/><o en="0" sp="1"><p v="0" sc="5" f="1"/></o></cir>');
  const history = new ScopeHistory(circuit, 10000);
  const initial = new CircuitSimulation(circuit).snapshot();
  const measured = new Map([[200, 2.5], [500, 1], [1000, .5], [1500, .323], [2000, .211], [3000, .090], [5000, .01651], [8000, .001291]]);
  for (let step = 1; step <= 8000; step++) {
    const voltage = step <= 100 ? 5 : 0;
    history.record({ time: step * circuit.timeStep, elements: [{ ...initial.elements[0]!, voltages: [voltage], voltage }] }, (step - 1) * circuit.timeStep, circuit.timeStep);
    if (step === 1) expect(history.snapshot()[0]!.samples[0]!.coupled![1024]!.values[0]).toBe(0);
    if (measured.has(step)) {
      const sample = history.snapshot()[0]!.samples.at(-1)!;
      expect(sample.values[0]).toBe(voltage);
      expect(Math.abs(sample.coupled![1024]!.values[0]! + measured.get(step)!)).toBeLessThan(step >= 5000 ? .00005 : .002);
    }
  }
  history.reset();
  history.record({ ...initial, time: circuit.timeStep }, 0, circuit.timeStep);
  expect(history.snapshot()[0]!.samples[0]!.coupled![1024]!.values).toEqual([0]);
});

test.each([1, 2, 8])("AC coupling keeps separate display windows and the saved sampling speed %s", speed => {
  const circuit = parseCircuit(`<cir><R x="0 0 64 0"/><o en="0" sp="${speed}"><p v="0" sc="5" f="1"/><p v="0" sc="5"/></o></cir>`);
  const history = new ScopeHistory(circuit, 10000), initial = new CircuitSimulation(circuit).snapshot();
  for (let step = 1; step <= 8000; step++) {
    const voltage = step <= 100 ? 5 : 0;
    history.record({ time: step * circuit.timeStep, elements: [{ ...initial.elements[0]!, voltages: [voltage], voltage }] }, (step - 1) * circuit.timeStep, circuit.timeStep);
  }
  const sample = history.snapshot()[0]!.samples.at(-1)!;
  expect(Math.abs(sample.coupled![256]!.values[0]!)).toBeLessThan(Math.abs(sample.coupled![512]!.values[0]!));
  expect(Math.abs(sample.coupled![512]!.values[0]!)).toBeLessThan(Math.abs(sample.coupled![1024]!.values[0]!));
  for (const values of Object.values(sample.coupled!)) {
    expect(values.values[1]).toBe(0);
    expect(values.minimum[0]!).toBeLessThanOrEqual(values.values[0]!);
    expect(values.maximum[0]!).toBeGreaterThanOrEqual(values.values[0]!);
  }
});

test("AC-coupled samples are included in the shared memory bound", () => {
  const circuit = parseCircuit('<cir><R x="0 0 64 0"/><o en="0" sp="1"><p v="0" sc="5" f="1"/></o></cir>');
  const sim = new CircuitSimulation(circuit, { maxScopeSamples: 4 });
  sim.step();
  expect(() => sim.step()).toThrow('scope sample limit');
});

test.each([[0, 100], [1, 25]])("scope work is bounded for flags %s and %s channels", (flags, count) => {
  const bare = '<R x="0 0 64 0"/>';
  expect(() => new CircuitSimulation(parseCircuit(`<cir>${bare}</cir>`), { maxWork: 100 }).step()).not.toThrow();
  const plots = Array.from({ length: count }, () => `<p v="0" sc="5" f="${flags}"/>`).join('');
  const sim = new CircuitSimulation(parseCircuit(`<cir>${bare}<o en="0">${plots}</o></cir>`), { maxWork: 100 });
  expect(() => sim.step()).toThrow('work limit');
});
