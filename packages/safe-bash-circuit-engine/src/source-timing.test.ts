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
