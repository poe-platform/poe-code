import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Public API measurements from live Falstad. getTime counts completed
// integration intervals; source waveforms are sampled at each interval's start.
test.each([
  [0, [5, 1.7687074829931968], [5, 2.8347228155509083]],
  [1, [0.1256504772166874, 1.0830808617268715], [0.6266661678215213, 0.855117955420413]]
])("source waveform %s preserves the imported RC startup at elapsed time", (waveform, first, later) => {
  const circuit = parseCircuit(`$ 1 .0001 .01 50 5
R 100 100 60 100 0 ${waveform} 40 5 0
r 100 100 100 180 0 100
c 100 180 100 260 0 .00001 1.25
g 100 260 100 292 0`);
  const sim = new CircuitSimulation(circuit);
  for (let reset = 0; reset < 2; reset++) {
    const a = sim.advance(.0002), b = sim.advance(.0004);
    expect(a.elements[0]!.voltage).toBeCloseTo(first![0]!, 12);
    expect(a.elements[2]!.voltage).toBeCloseTo(first![1]!, 12);
    expect(b.elements[0]!.voltage).toBeCloseTo(later![0]!, 12);
    expect(b.elements[2]!.voltage).toBeCloseTo(later![1]!, 12);
    sim.reset();
  }
});

// Live public API samples include exact square-wave edges and negative phases.
test.each([
  [2, 50000, 5e-06, 0, 0.5, [5, 5, -5, -5, 5, 5, 5, -5, 5, 5, 5, -5, 5, 5, -5, -5]],
  [5, 50000, 5e-06, 0, 0.5, [5, 0, 0, 0, 5, 0, 0, 0, 5, 0, 0, 0, 5, 0, 0, 0]],
  [2, 100000, 5e-06, 0, 0.5, [5, -5, 5, -5, 5, 5, 5, -5, 5, -5, 5, -5, 5, -5, 5, -5]],
  [5, 100000, 5e-06, 0, 0.5, [5, 0, 5, 0, 5, 0, 5, 0, 5, 0, 5, 0, 5, 0, 5, 0]],
  [2, 1, 0.125, 0, 0.5, [5, 5, 5, 5, 5, -5, -5, -5, 5, 5, 5, 5, 5, -5, -5, -5]],
  [5, 1, 0.125, 0, 0.5, [5, 5, 0, 0, 0, 0, 0, 0, 5, 5, 0, 0, 0, 0, 0, 0]],
  [2, 1, 0.125, 3.141592653589793, 0.5, [5, -5, -5, -5, 5, 5, 5, 5, 5, -5, -5, -5, 5, 5, 5, 5]],
  [5, 1, 0.125, 3.141592653589793, 0.5, [0, 0, 0, 0, 5, 5, 0, 0, 0, 0, 0, 0, 5, 5, 0, 0]],
  [2, 1, 0.125, -3.141592653589793, 0.5, [5, -5, -5, -5, 5, 5, 5, 5, 5, -5, -5, -5, 5, 5, 5, 5]],
  [5, 1, 0.125, -3.141592653589793, 0.5, [0, 0, 0, 0, 5, 5, 0, 0, 0, 0, 0, 0, 5, 5, 0, 0]],
  [2, 2000, 5e-06, 0, 0.5, [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]],
  [5, 2000, 5e-06, 0, 0.5, [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]],
  [2, 100, 5e-06, 0, 0.5, [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]],
  [5, 100, 5e-06, 0, 0.5, [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]],
  [2, 1, 0.125, 0, 0, [5, -5, -5, -5, -5, -5, -5, -5, 5, -5, -5, -5, -5, -5, -5, -5]],
  [5, 1, 0.125, 0, 0, [5, 5, 0, 0, 0, 0, 0, 0, 5, 5, 0, 0, 0, 0, 0, 0]],
  [2, 1, 0.125, 0, 1, [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5]],
  [5, 1, 0.125, 0, 1, [5, 5, 0, 0, 0, 0, 0, 0, 5, 5, 0, 0, 0, 0, 0, 0]]
] as const)("waveform %s frequency %s timestep %s phase %s duty %s preserves live boundaries", (kind, frequency, timeStep, phase, duty, expected) => {
  const simulation = new CircuitSimulation(parseCircuit(`$ 1 ${timeStep} 1 50 5\nR 240 240 208 208 0 ${kind} ${frequency} 5 0 ${phase} ${duty}`));
  for (const voltage of expected) expect(simulation.step().elements[0]!.voltage).toBe(voltage);
});
