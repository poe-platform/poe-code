import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Public API measurements: breakdown and holding thresholds sample the
// previous completed interval, even when another device requests Newton solves.
test.each([-2000, -1000, -500, 0, 500, 999, 1000, 1001, 2000])("spark gap at %s V has delayed, bidirectional breakdown", voltage => {
  const circuit = parseCircuit(`R 80 128 32 128 0 0 40 ${voltage}\n187 80 128 160 128 0 1000 1e9 1000 .001\ng 160 128 160 160 0`);
  expect(elementPins(circuit.elements[1]!)).toEqual([[80, 128], [160, 128]]);
  const sim = new CircuitSimulation(circuit);
  for (let run = 0; run < 2; run++) {
    expect(sim.step().elements[1]!.current).toBeCloseTo(voltage / 1e9, 12);
    const state = sim.step(), current = voltage / (Math.abs(voltage) > 1000 ? 1000 : 1e9);
    expect(state.elements[1]!.current).toBeCloseTo(current, 12);
    expect(state.elements[1]!.currents).toEqual([current, -current]);
    expect(state.elements[0]!.current).toBeCloseTo(-current, 12);
    sim.reset();
  }
});

test.each([false, true])("spark gap latch samples once per step with nonlinear=%s", nonlinear => {
  const circuit = parseCircuit(`R 80 128 32 128 0 0 40 2000\nr 80 128 160 128 0 1000\n187 160 128 240 128 0 1000 1e9 1000 .001\ng 240 128 240 160 0${nonlinear ? "\nd 0 0 32 0 1 .805904783\ng 0 0 0 16 0\ng 32 0 32 16 0" : ""}`);
  const sim = new CircuitSimulation(circuit);
  for (const voltage of [1999.9980000020003, 1000, 1000]) expect(sim.step().elements[2]!.voltage).toBeCloseTo(voltage, 9);
});

test.each([.001, .1, 1])("spark gap triangle drive retains measured holding-current behavior at %s A", hold => {
  const circuit = parseCircuit(`$ 1 .0001\nR 80 128 32 128 0 3 50 2000 0 0 .5\nr 80 128 160 128 0 1000\n187 160 128 240 128 0 1000 1e9 1000 ${hold}\ng 240 128 240 160 0`);
  const sim = new CircuitSimulation(circuit), samples = Array.from({ length: 100 }, () => sim.step().elements[2]!);
  expect(samples[0]!.current).toBeCloseTo(-1.999998000002e-6, 12);
  expect(samples[1]!.current).toBeCloseTo(-.98, 12);
  if (hold === 1) {
    expect(samples[2]!.current).toBeCloseTo(-1.91999808000192e-6, 12);
    expect(samples[3]!.current).toBeCloseTo(-.94, 12);
  } else {
    expect(samples[45]!.current).toBeCloseTo(-.1, 12);
    expect(samples[47]!.current).toBeCloseTo(hold === .1 ? -1.1999988000012012e-7 : -.06, 12);
    expect(samples[76]!.current).toBeCloseTo(1.039998960001043e-6, 12);
    expect(samples[77]!.current).toBeCloseTo(.54, 12);
  }
});

test("XML spark gap defaults and custom thresholds match live imports", () => {
  const defaults = parseCircuit('<cir><SparkGap x="0 0 80 0"/></cir>').elements[0]!;
  expect(defaults.params).toEqual([1000, 1e9, 1000, .001]);
  const circuit = parseCircuit('<cir><R x="80 128 32 128" maxv="2000"/><SparkGap x="80 128 160 128" on="100" of="100000" br="10" ho=".01"/><g x="160 128 160 160"/></cir>');
  const sim = new CircuitSimulation(circuit);
  expect(sim.step().elements[1]!.current).toBeCloseTo(.02, 12);
  expect(sim.step().elements[1]!.current).toBeCloseTo(20, 12);
});

test.each(["0 1e9 1000 .001", "1000 -1 1000 .001", "1000 1e9 -1 .001", "1000 1e9 1000 -1"])("spark gap rejects invalid physical parameters %s", parameters => {
  expect(() => parseCircuit(`187 0 0 80 0 0 ${parameters}`)).toThrow("spark gap");
});

test("spark gap uses facing electrodes without inserting CSS", () => {
  const circuit = parseCircuit('187 0 0 80 0 0 1000 1e9 1000 .001');
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg).toContain('M30 -6L36 0L30 6Z');
  expect(svg).toContain('M50 -6L44 0L50 6Z');
  expect(svg).not.toContain('<style');
});
