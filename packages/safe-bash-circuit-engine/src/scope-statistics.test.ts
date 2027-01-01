import { scopeStatistics } from "./scope-statistics.js";
import native from "./scope-statistics-native.json" with { type: "json" };
import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

const source = (flags: number, value = 0, waveform = 2) => `<cir ts=".000005"><R x="160 128 96 128" wf="${waveform}" fr="1000" maxv="5" bias="5" dutyCycle=".25"/><r x="160 128 288 128" r="1000"/><g x="288 128 320 128"/><o en="1" sp="4" f="x${flags.toString(16)}"><p v="${value}" sc="5"/></o></cir>`;

// Public canvas controls identify 0x4000 as RMS (mean for power), 0x8000
// as duty cycle. Constant signals and incomplete cycles show neither reading.
test.each(["light", "dark"] as const)("%s scopes show requested RMS and duty readings", theme => {
  const circuit = parseCircuit(source(0xc002));
  const state = new CircuitSimulation(circuit).advance(.04);
  const svg = renderCircuit(circuit, state, { theme });
  expect(svg).toContain("RMS 4.8 V");
  expect(svg).toContain("Duty cycle 26%");
});

test.each([[0x4002, "RMS", "Duty cycle"], [0x8002, "Duty cycle", "RMS"]] as const)("scope flag %s selects only its requested statistic", (flags, shown, hidden) => {
  const circuit = parseCircuit(source(flags));
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).advance(.04));
  expect(svg).toContain(shown); expect(svg).not.toContain(hidden);
});

test("power scopes show mean power rather than root-mean-square power", () => {
  const circuit = parseCircuit(source(0x4002, 7));
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).advance(.04));
  expect(svg).toContain("Mean 24 mW"); expect(svg).not.toContain("RMS");
});

test.each([0, 1, 32, 200, 300, 400])("scope statistics wait for complete cycles at step %s", steps => {
  const circuit = parseCircuit(source(0xc002)), sim = new CircuitSimulation(circuit);
  for (let i = 0; i < steps; i++) sim.step();
  const svg = renderCircuit(circuit, sim.snapshot());
  expect(svg).not.toContain("RMS"); expect(svg).not.toContain("Duty cycle");
});

test("a constant scope does not invent periodic statistics", () => {
  const circuit = parseCircuit(source(0xc002, 0, 0));
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).advance(.04));
  expect(svg).not.toContain("RMS"); expect(svg).not.toContain("Duty cycle");
});

// Source, step counts and rounded readings are retained from independent
// public canvas observations. The 1000px viewport has a 584px scope plot.
test.each(native)("statistics agree with native canvas control $name", ({ source, steps, slots, expected }) => {
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  for (let i = 0; i < steps; i++) sim.step();
  const actual = scopeStatistics(sim.snapshot().scopes![0]!, 0, slots);
  if (expected.duty === undefined) { expect(actual).toBeUndefined(); return; }
  expect(actual).toBeDefined();
  expect(actual!.duty).toBe(expected.duty);
  if (expected.rms !== undefined) expect(Math.abs(actual!.rms - expected.rms)).toBeLessThanOrEqual(expected.precision!);
  if (expected.average !== undefined) expect(Math.abs(actual!.average - expected.average)).toBeLessThanOrEqual(expected.precision!);
});
