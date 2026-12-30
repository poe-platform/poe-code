import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

test.each([
  "", "g 160 128 128 128 0", "s 160 128 288 128 0 1 false",
  "i 288 128 160 128 0 .001", "i 288 128 160 128 0 .002",
  "150 80 112 160 112 0 2 0 5\nw 80 96 160 128 0\nw 80 128 288 128 0"
])("current sources without a return path are disabled: %s", extra => {
  const sim = new CircuitSimulation(parseCircuit(`i 160 128 288 128 0 .001\n${extra}`));
  for (let run = 0; run < 2; run++) {
    const state = sim.step();
    expect(state.elements[0]!.current).toBe(0);
    expect(state.elements[0]!.voltages).toEqual([0, 0]);
    sim.reset();
  }
});

test.each([
  ["r 160 128 288 128 0 1000", -1],
  ["c 160 128 288 128 0 .000001 0", -.0025],
  ["s 160 128 288 128 0 0 false", 0]
] as const)("a closed %s path retains the configured current", (path, voltage) => {
  const state = new CircuitSimulation(parseCircuit(`i 160 128 288 128 0 .001\n${path}`)).step();
  expect(state.elements[0]!.current).toBe(.001);
  expect(state.elements[0]!.voltage).toBeCloseTo(voltage, 10);
});

test.each([0, 1e-10, 1.00001e-10, -.001, .001])("inductor history %s is checked in source order", saved => {
  for (const reverse of [false, true]) {
    const elements = ['i 160 128 288 128 0 .001', `l 288 128 160 128 0 1 ${saved}`];
    const sim = new CircuitSimulation(parseCircuit((reverse ? elements.reverse() : elements).join('\n')));
    for (let run = 0; run < 2; run++) {
      const state = sim.step(), current = reverse || Math.abs(saved) <= 1e-10 ? .001 : 0;
      expect(state.elements[reverse ? 1 : 0]!.current).toBe(current);
      expect(state.elements[reverse ? 0 : 1]!.current).toBeCloseTo(current, 12);
      expect(state.elements[reverse ? 1 : 0]!.voltage).toBeCloseTo(-current * 400000, 8);
      sim.reset();
    }
  }
});
