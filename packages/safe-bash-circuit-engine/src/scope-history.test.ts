import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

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
