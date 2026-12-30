import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Unmodified built-in LED model, sampled with live Falstad's public current API.
test.each([
  [-5, -9.32e-11], [-1, -9.319706332157298e-11], [.5, 1.6510147935908846e-8],
  [0, 0], [1, 2.9577481270704666e-6], [1.6, .0014846716512766998],
  [1.8, .011749021791145512], [2, .09025491474272733],
  [2.2, .5797450694848872], [2.4, 2.238443977732196]
])("modern LED model current at %s V matches live Falstad in both formats", (voltage, current) => {
  for (const source of [
    `<cir><R x="100 100 100 60" maxv="${voltage}"/><LED x="100 100 100 180" mo="default-led"/><g x="100 180 100 212"/></cir>`,
    `<cir><R x="100 100 100 60" maxv="${voltage}"/><LED x="100 100 100 180"/><g x="100 180 100 212"/></cir>`,
    `R 100 100 100 60 0 0 40 ${voltage}\n162 100 100 100 180 2 default-led 1 0 0 .01\ng 100 180 100 212 0`
  ]) {
    const simulation = new CircuitSimulation(parseCircuit(source));
    const state = simulation.step();
    expect(state.elements[1]!.voltage).toBeCloseTo(voltage, 10);
    expect(state.elements[1]!.current).toBeCloseTo(current, Math.abs(current) < 1e-7 ? 13 : 9);
    expect(state.elements[0]!.current + state.elements[1]!.current).toBeCloseTo(0, 9);
  }
});

test("modern LED series resistance limits large forward current", () => {
  const circuit = parseCircuit('<cir><R x="100 100 100 60" maxv="5"/><LED x="100 100 100 180" mo="default-led"/><g x="100 180 100 212"/></cir>');
  const current = new CircuitSimulation(circuit).step().elements[1]!.current;
  expect(current).toBeGreaterThan(50);
  expect(current).toBeLessThan(60);
  // Shockley voltage plus the 42 mΩ internal resistance reproduces the applied bias.
  expect(3.73 * .025865 * Math.log1p(current / 9.32e-11) + .042 * current).toBeCloseTo(5, 9);
});
