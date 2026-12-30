import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Unmodified input/output observations from the public CircuitJS1 API.
test.each([0, 2, 4])("555 flags %s retain the previous step's latch input and one-ohm output drive", flags => {
  for (const resistance of [10, 1000, 1e9]) for (const trigger of [0, 5]) {
    const ground = flags & 4 ? 1 : 0;
    const source = `165 240 240 288 240 ${flags} 0
R 304 208 304 176 0 0 40 ${ground + 5}
R 240 336 208 336 0 0 40 ${ground + trigger}
R 240 368 208 368 0 0 40 ${ground}
r 368 304 432 304 0 ${resistance}
R 432 304 464 304 0 0 40 ${ground}
${flags & 6 ? "R 368 272 400 272 0 0 40 5\n" : ""}${flags & 4 ? "R 336 400 368 400 0 0 40 1\n" : ""}`;
    const sim = new CircuitSimulation(parseCircuit(source));
    for (let reset = 0; reset < 2; reset++) {
      for (let step = 0; step < 8; step++) {
        const state = sim.step(), output = step && !trigger ? 5 * resistance / (resistance + 1) : 0;
        expect(state.elements[0]!.voltages[5]).toBeCloseTo(ground + output, 10);
        expect(state.elements[4]!.current).toBeCloseTo(output / resistance, 10);
        expect(state.elements[0]!.current).toBe(0);
        expect(state.elements[0]!.voltages[4]).toBeCloseTo((ground / 10000 + (ground + 5) / 5000) / (.0003 + 1e-8), 10);
        expect(state.elements[0]!.voltages[0]).toBeCloseTo(step && !trigger ? 0 : ground / (1 + 1e-7), 10);
        expect(state.elements[0]!.currents[5]).toBeCloseTo(-output / resistance, 10);
      }
      sim.reset();
    }
  }
});

// Open timer terminals each receive the live simulator's 100 MΩ reference.
test.each([0, 2, 5])("555 saved output %s does not skip the first-step reset", saved => {
  const source = `165 240 240 288 240 4 ${saved}
R 304 208 304 176 0 0 40 6
R 240 336 208 336 0 0 40 1
R 240 368 208 368 0 0 40 1
R 368 272 400 272 0 0 40 5
R 336 400 368 400 0 0 40 1`;
  const sim = new CircuitSimulation(parseCircuit(source));
  expect(sim.step().elements[0]!.voltages[5]).toBeCloseTo(.9999999900000002, 10);
  const next = sim.step().elements[0]!;
  expect(next.voltages[0]).toBe(0);
  expect(next.voltages[4]).toBeCloseTo(4.333188893703544, 10);
  expect(next.voltages[5]).toBeCloseTo(5.999999940000001, 10);
});

// Independent rail, resistor, capacitor and open-terminal probes.
test.each([
  {"name": "low", "source": "165 240 240 288 240 4 0\nR 304 208 304 176 0 0 40 6\nR 240 336 208 336 0 0 40 6\nR 240 368 208 368 0 0 40 1\nR 368 272 400 272 0 0 40 5\nR 336 400 368 400 0 0 40 1\n", "frames": [[0.99999990000001, 6, 1, 6, 4.333188893703543, 0.9999999900000002, 5, 1], [0.99999990000001, 6, 1, 6, 4.333188893703543, 0.9999999900000002, 5, 1]]},
  {"name": "control-resistor", "source": "165 240 240 288 240 4 0\nR 304 208 304 176 0 0 40 6\nR 240 336 208 336 0 0 40 1\nR 240 368 208 368 0 0 40 1\nR 368 272 400 272 0 0 40 5\nR 336 400 368 400 0 0 40 1\nr 304 400 304 448 0 1000000\ng 304 448 304 464 0\n", "frames": [[0.99999990000001, 1, 1, 6, 4.318936877076411, 0.9999999900000002, 5, 1], [0, 1, 1, 5.999999999999999, 4.318936877076411, 5.99999994, 5, 1]]},
  {"name": "control-capacitor", "source": "165 240 240 288 240 4 0\nR 304 208 304 176 0 0 40 6\nR 240 336 208 336 0 0 40 1\nR 240 368 208 368 0 0 40 1\nR 368 272 400 272 0 0 40 5\nR 336 400 368 400 0 0 40 1\nc 304 400 304 448 0 .000001 0\ng 304 448 304 464 0\n", "frames": [[0.99999990000001, 1, 1, 6, 0.003247564326754935, 0.9999999900000002, 5, 1], [0.99999990000001, 1, 1, 6, 0.00973782528454646, 0.9999999900000002, 5, 1], [0.99999990000001, 1, 1, 6, 0.01621835814697282, 0.9999999900000002, 5, 1], [0.99999990000001, 1, 1, 6, 0.022689177495241162, 0.9999999900000002, 5, 1]]},
  {"name": "control-wire", "source": "165 240 240 288 240 4 0\nR 304 208 304 176 0 0 40 6\nR 240 336 208 336 0 0 40 1\nR 240 368 208 368 0 0 40 1\nR 368 272 400 272 0 0 40 5\nR 336 400 368 400 0 0 40 1\nw 304 400 304 448 0\n", "frames": [[0.99999990000001, 1, 1, 6, 4.333188893703543, 0.9999999900000002, 5, 1], [0, 1, 1, 6, 4.333188893703544, 5.999999940000001, 5, 1]]},
  {"name": "discharge-resistor", "source": "165 240 240 288 240 4 0\nR 304 208 304 176 0 0 40 6\nR 240 336 208 336 0 0 40 1\nR 240 368 208 368 0 0 40 1\nR 368 272 400 272 0 0 40 5\nR 336 400 368 400 0 0 40 1\nr 240 272 208 272 0 1000000\nR 208 272 176 272 0 0 40 1\n", "frames": [[1, 1, 1, 6, 4.333188893703543, 0.9999999900000002, 5, 1], [1, 1, 1, 6, 4.333188893703544, 5.999999940000001, 5, 1]]},
  {"name": "floating-trigger", "source": "165 240 240 288 240 4 0\nR 304 208 304 176 0 0 40 6\nR 240 368 208 368 0 0 40 1\nR 368 272 400 272 0 0 40 5\nR 336 400 368 400 0 0 40 1\n", "frames": [[0.99999990000001, 0, 1, 6, 4.333188893703543, 0.9999999900000002, 5, 1], [0, 0, 1, 6, 4.333188893703544, 5.999999940000001, 5, 1]]},
  {"name": "floating-supply", "source": "165 240 240 288 240 4 0\nR 240 336 208 336 0 0 40 1\nR 240 368 208 368 0 0 40 1\nR 368 272 400 272 0 0 40 5\nR 336 400 368 400 0 0 40 1\n", "frames": [[0.99999990000001, 1, 1, 0.9997500574868777, 0.9998000449897521, 0.9999999900000002, 5, 1], [0.99999990000001, 1, 1, 0.9997500574868777, 0.9998000449897521, 0.9999999900000002, 5, 1]]}
])("555 topology matches live terminals: $name", ({ source, frames }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  for (const frame of frames) {
    const actual = simulation.step().elements[0]!;
    frame.forEach((voltage, pin) => expect(actual.voltages[pin]).toBeCloseTo(voltage, 10));
    expect(actual.currents.reduce((sum, value) => sum + value, 0)).toBeCloseTo(0, 10);
  }
});

test("unchanged duty-cycle oscillator switches on the same completed steps", () => {
  const sim = new CircuitSimulation(parseCircuit("$ 1 5.0000000000000004e-8 7.010541234668786 69 10 50 5e-11\n165 224 144 272 144 4 4.999954555803549\nw 192 240 224 240 0\nw 192 240 192 272 0\nw 192 272 224 272 0\nc 192 384 192 432 4 2.5e-10 2.447660113598445 0.001 0\ng 192 432 192 448 0 0\nd 352 352 304 352 2 default\nw 352 208 352 352 0\nR 288 112 288 80 0 0 40 5 0 0 0.5\nO 352 208 416 208 0 0\ng 320 304 320 320 0 0\nw 288 112 352 112 0\nw 352 112 352 176 0\n174 304 416 272 368 1 100000 0.5 Resistance\nd 304 416 352 416 2 default\nw 352 416 352 352 0\nw 272 384 192 384 0\nw 192 384 192 272 0\no 4 2 0 4099 10 0.000390625 0 2 4 3\no 9 2 0 36874 10 0.00009765625 1 1\n"));
  const observations = [[111, 2.8253289036212982e-05], [112, 2.81444875630764e-05], [113, 4.9999392204587085], [114, 4.999939458583727], [201, 4.999956953583044], [401, 4.2679494250740984e-05], [513, 4.999940192860369]];
  let step = 0;
  for (const [target, voltage] of observations) {
    while (step < target!) { sim.step(); step++; }
    expect(sim.snapshot().elements[0]!.voltages[5]).toBeCloseTo(voltage!, 7);
  }
});
