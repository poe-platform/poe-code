import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Measured against independent live imports, before the first solver step.
test.each([{"xml": false, "saved": -2, "source": "$ 1 1e-6 10 50 5\na 100 100 200 100 0 15 -15 1000000 0 -2\ng 100 84 100 52 0\nr 100 116 200 100 0 1000\nr 100 116 100 160 0 1000\ng 100 160 100 192 0", "output": -15.000750022501126}, {"xml": false, "saved": 2, "source": "$ 1 1e-6 10 50 5\na 100 100 200 100 0 15 -15 1000000 0 2\ng 100 84 100 52 0\nr 100 116 200 100 0 1000\nr 100 116 100 160 0 1000\ng 100 160 100 192 0", "output": 15.000750022501126}, {"xml": true, "saved": -2, "source": "<cir ts=\"1e-6\"><a x=\"100 100 200 100\" vd=\"-2\"/><g x=\"100 84 100 52\"/><r x=\"100 116 200 100\" r=\"1000\"/><r x=\"100 116 100 160\" r=\"1000\"/><g x=\"100 160 100 192\"/></cir>", "output": -15.000750022501126}, {"xml": true, "saved": 2, "source": "<cir ts=\"1e-6\"><a x=\"100 100 200 100\" vd=\"2\"/><g x=\"100 84 100 52\"/><r x=\"100 116 200 100\" r=\"1000\"/><r x=\"100 116 100 160\" r=\"1000\"/><g x=\"100 160 100 192\"/></cir>", "output": 15.000750022501126}])("saved op-amp input selects the initial feedback rail (XML $xml, input $saved)", ({ source, output }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  for (let step = 0; step < 4; step++) expect(sim.step().elements[0]!.voltage).toBeCloseTo(output, 10);
  // Actual Reset clears saved input bias; the unbiased loop selects the positive rail.
  sim.reset();
  expect(sim.step().elements[0]!.voltage).toBeCloseTo(15.000750022501126, 10);
});

const relaxation = "$ 1 0.000015625 0.8031194996067259 61 10 50\na 304 368 432 368 0 15 -15 1000000 -1.5681323209337186 -7.500296600717604\nw 304 352 304 304 0\nr 304 304 432 304 0 10000\nw 432 304 432 368 0\nw 432 368 432 432 0\nr 432 432 304 432 0 100000\nw 304 384 304 432 0\nr 304 432 208 432 0 100000\ng 208 432 208 464 0\nc 304 304 208 304 0 4e-7 -1.5681323209337186\ng 208 304 208 336 0\n211 432 368 512 368 0 1 8000 1\no 9 8 0 2083 10 0.0125 0 -1 0\no 11 16 0 2090 20 0.00009765625 1 -1 0\n";
test("real relaxation oscillator preserves its saved startup branch", () => {
  const sim = new CircuitSimulation(parseCircuit(relaxation));
  const samples = [{"step": 1, "pins": [-1.5943164500993139, -7.500295291471559, -15.000590582884138]}, {"step": 2, "pins": [-1.6465826158667438, -7.500292678006559, -15.000585356006216]}, {"step": 3, "pins": [-1.6986449945680706, -7.500290074773375, -15.000580149508021]}, {"step": 100, "pins": [-5.89387500381004, -7.500080302786927, -15.0001606055299]}, {"step": 149, "pins": [-7.480204042859563, -7.5000009823611435, -15.00000196469395]}];
  let step = 0;
  for (const sample of samples) {
    while (step < sample.step) { sim.step(); step++; }
    sim.snapshot().elements[0]!.voltages.forEach((voltage, pin) => expect(voltage).toBeCloseTo(sample.pins[pin]!, 5));
  }
});

// Repeated live imports vary by 1–2 timesteps at comparator transitions.
// Compare the oscillation period with the RC law, not one run's edge indices.
test("real relaxation oscillator follows its RC period after saved startup", () => {
  const circuit = parseCircuit(relaxation), sim = new CircuitSimulation(circuit);
  const edges: number[] = [];
  let previous = false;
  for (let step = 1; step <= 3000; step++) {
    const high = sim.step().elements[0]!.voltage > 0;
    if (high !== previous) edges.push(step);
    previous = high;
  }
  expect(edges.length).toBe(11);
  expect(edges[0]).toBeGreaterThanOrEqual(150);
  expect(edges[0]).toBeLessThanOrEqual(151);
  const halfPeriod = 10000 * 4e-7 * Math.log(3) / circuit.timeStep;
  for (let edge = 1; edge < edges.length; edge++) {
    expect(Math.abs(edges[edge]! - edges[edge - 1]! - halfPeriod)).toBeLessThan(2);
  }
});
