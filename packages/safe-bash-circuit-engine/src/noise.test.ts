import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Live n and waveform-6 records produce zero on the first step, then one
// uniform sample per interval in [bias-amplitude, bias+amplitude].
test.each([
  'n 0 0 -64 0 0 1 40 5 2',
  'R 0 0 -64 0 0 6 40 5 2',
  'v 0 80 0 0 0 6 40 5 2',
])("noise source %s preserves range, offset, loading and reset", source => {
  const circuit = parseCircuit(`${source}\nr 0 0 0 80 0 1000\ng 0 80 0 112 0`);
  const sim = new CircuitSimulation(circuit);
  expect(sim.step().elements[1]!.voltage).toBe(0);
  const samples = Array.from({ length: 4096 }, () => {
    const state = sim.step(), voltage = state.elements[1]!.voltage;
    expect(voltage).toBeGreaterThanOrEqual(-3);
    expect(voltage).toBeLessThanOrEqual(7);
    expect(state.elements[1]!.current).toBeCloseTo(voltage / 1000, 12);
    return voltage;
  });
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  const variance = samples.reduce((sum, value) => sum + (value - 2) ** 2, 0) / samples.length;
  expect(Math.abs(mean - 2)).toBeLessThan(.15);
  expect(Math.abs(variance - 25 / 3)).toBeLessThan(.6);
  expect(new Set(samples).size).toBeGreaterThan(4000);
  sim.reset(); sim.step();
  for (const voltage of samples.slice(0, 30)) expect(sim.step().elements[1]!.voltage).toBe(voltage);
  const svg = renderCircuit(circuit, sim.snapshot());
  expect(svg).toContain('>Noise</text>');
  expect(svg).not.toContain('d="undefined"');
});

test("XML noise sources retain internal resistance and independent samples", () => {
  const circuit = parseCircuit('<cir><R x="0 0 -64 0" wf="6" maxv="5" ir="1000"/><r x="0 0 0 80" r="1000"/><g x="0 80 0 112"/><R x="120 0 184 0" wf="6" maxv="5"/><r x="120 0 120 80" r="1000"/><g x="120 80 120 112"/></cir>');
  const sim = new CircuitSimulation(circuit);
  sim.step();
  let independent = false;
  for (let step = 0; step < 50; step++) {
    const state = sim.step(), first = state.elements[0]!, second = state.elements[3]!;
    expect(Math.abs(first.voltage)).toBeLessThanOrEqual(2.5);
    expect(Math.abs(second.voltage)).toBeLessThanOrEqual(5);
    independent ||= first.voltage * 2 !== second.voltage;
    expect(first.current).toBeCloseTo(-first.voltage / 1000, 12);
  }
  expect(independent).toBe(true);
});
