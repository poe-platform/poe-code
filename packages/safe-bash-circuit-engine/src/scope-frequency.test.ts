import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import native from "./scope-frequency-native.json" with { type: "json" };
import { scopeFrequency } from "./scope-frequency.js";

const source = (flags: number, value = 0, waveform = 1) => `<cir ts=".000005"><R x="160 128 96 128" wf="${waveform}" fr="1000" maxv="5" bias="0"/><r x="160 128 288 128" r="1000"/><g x="288 128 320 128"/><o en="1" sp="4" f="x${flags.toString(16)}"><p v="${value}" sc="5"/></o></cir>`;

test.each(["light", "dark"] as const)("%s scopes draw the saved frequency reading", theme => {
  const circuit = parseCircuit(source(0xa));
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).advance(.04096), { theme });
  expect(svg).toContain("Frequency 1000 Hz");
});

test("power scopes measure the signal's doubled frequency", () => {
  const circuit = parseCircuit(source(0xa, 7));
  expect(renderCircuit(circuit, new CircuitSimulation(circuit).advance(.04096))).toContain("Frequency 2 kHz");
});

test("frequency coexists with RMS and duty readings", () => {
  const circuit = parseCircuit(source(0xc00a));
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).advance(.04096));
  expect(svg).toContain("Frequency 1000 Hz");
  expect(svg).toContain("RMS ");
  expect(svg).toContain("Duty cycle ");
});

test.each([0, 1, 200, 400])("frequency waits for a complete period at step %s", steps => {
  const circuit = parseCircuit(source(0xa)), sim = new CircuitSimulation(circuit);
  for (let i = 0; i < steps; i++) sim.step();
  expect(renderCircuit(circuit, sim.snapshot())).not.toContain("Frequency ");
});

test.each([[2, 1], [0xa, 0]])("frequency stays hidden for flags %s and waveform %s", (flags, waveform) => {
  const circuit = parseCircuit(source(flags, 0, waveform));
  expect(renderCircuit(circuit, new CircuitSimulation(circuit).advance(.04096))).not.toContain("Frequency ");
});

// Rounded labels and sources were observed through the public canvas. Adaptive
// controls replay measured step intervals on the independently driven resistor;
// the disconnected UJT that sets that clock is outside this display regression.
test.each(native)("frequency agrees with public control $name", ({ source, steps, slots, expected, ...control }) => {
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  if ("intervals" in control) {
    for (const [interval, count] of control.intervals!) for (let i = 0; i < count!; i++) sim.step(interval);
  } else for (let i = 0; i < steps; i++) sim.step();
  const frequency = scopeFrequency(sim.snapshot().scopes![0]!, 0, slots, circuit.timeStep * circuit.scopes![0]!.speed);
  if (expected.frequency === undefined) expect(frequency).toBeUndefined();
  else {
    expect(frequency).toBeDefined();
    expect(Math.abs(frequency! - expected.frequency)).toBeLessThanOrEqual(expected.precision!);
  }
});

test.each([[300, 120, true], [64, 32, false]] as const)("embedded %s by %s scopes only draw frequency when it fits", (width, height, shown) => {
  const circuit = parseCircuit(`<cir ts=".000005"><R x="160 128 96 128" wf="1" fr="1000" maxv="5"/><r x="160 128 288 128" r="1000"/><g x="288 128 320 128"/><Scope x="320 160 ${320 + width} ${160 + height}"><o en="1" sp="4" f="xa" p="-1"><p v="0" sc="5"/></o></Scope></cir>`);
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).advance(.04096));
  expect(svg.includes("Frequency 1000 Hz")).toBe(shown);
});
