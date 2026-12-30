import { expect, test } from "vitest";
import { elementPins } from "./geometry.js";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Live Falstad measurements with dt=1 ms. Include both sweep boundaries.
test.each([
  [0, [[6, 1.9568683341860122], [104, -1.1152297880440962], [303, -4.63251181602718]]],
  [1, [[7, 1.9647122123563585], [105, 4.905949272922103], [301, 4.623270110655399]]],
  [2, [[7, 2.436250628626661], [102, 2.4087683705089287], [305, -0.6765027852770584]]],
  [3, [[7, 1.9647122123563585], [102, 4.999999250248813], [302, 4.259390366481446]]]
] as const)("frequency sweep flags %s reproduce the live linear/logarithmic and repeating/bidirectional modes", (flags, samples) => {
  for (const source of [
    `$ 1 .001 2 50 5\n170 100 100 60 100 ${flags} 10 150 5 .1\nr 100 100 100 180 0 1000\ng 100 180 100 212 0`,
    `<cir ts=".001"><sw x="100 100 60 100" f="${flags}" mi="10" ma="150" mv="5" sw=".1"/><r x="100 100 100 180" r="1000"/><g x="100 180 100 212"/></cir>`
  ]) {
    const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
    expect(elementPins(circuit.elements[0]!)).toEqual([[100, 100]]);
    for (let reset = 0; reset < 2; reset++) {
      for (let step = 1; step <= 305; step++) {
        const state = sim.step(), sample = samples.find(([count]) => count === step);
        if (sample) {
          expect(state.elements[0]!.voltage).toBeCloseTo(sample[1], 7);
          expect(state.elements[0]!.current).toBeCloseTo(-sample[1] / 1000, 10);
        }
      }
      sim.reset();
    }
    expect(renderCircuit(circuit, sim.step())).toContain("10 Hz–150 Hz");
  }
});

test.each(["0 100 5 .1", "100 10 5 .1", "10 100 5 0", "10 100 5 -1"])("rejects invalid sweep limits: %s", fields => {
  expect(() => parseCircuit(`170 0 0 40 0 0 ${fields}`)).toThrow("sweep");
});

test("animation frame boundaries do not change a sweep's turning point through roundoff", () => {
  const circuit = parseCircuit("$ 1 .0001 1 50 5\n170 0 0 -40 0 2 100 2000 5 .15");
  const continuous = new CircuitSimulation(circuit), frames = new CircuitSimulation(circuit);
  for (let frame = 0; frame < 12; frame++) {
    let expected = continuous.snapshot();
    for (let step = 0; step < 300; step++) expected = continuous.step();
    const actual = frames.advance(expected.time - frames.snapshot().time);
    expect(actual.elements[0]!.voltage).toBeCloseTo(expected.elements[0]!.voltage, 10);
    expect(actual.time).toBeCloseTo(expected.time, 12);
  }
});
