import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import { scopeMeasurement } from "./scope-measurement.js";
import native from "./igbt-scope-native.json" with { type: "json" };

// Public scope readouts confirm Vce, Ic and Vce*Ic at three emitter references.
test.each(native.controls)("IGBT scope quantities: $name", control => {
  const circuit = parseCircuit(control.source), simulation = new CircuitSimulation(circuit);
  for (let step = 0; step < 32; step++) simulation.step();
  const snapshot = simulation.snapshot(), state = snapshot.elements[0]!;
  for (const [code, value, unit] of [[0, control.voltage, "V"], [3, control.current, "A"], [7, control.power, "W"]] as const) {
    const reading = scopeMeasurement(circuit.elements[0]!, state, code);
    expect(reading.unit).toBe(unit);
    expect(reading.value).toBeCloseTo(value, 10);
  }
  expect(snapshot.scopes![0]!.samples.at(-1)!.values[0]).toBeCloseTo(control.voltage, 10);
});

test("saved IGBT switching scopes retain collector-emitter polarity and extrema", () => {
  const circuit = parseCircuit(native.actual.source), simulation = new CircuitSimulation(circuit);
  for (let step = 0; step < 32; step++) simulation.step();
  const scopes = simulation.snapshot().scopes!;
  for (const [device, panel] of [0, 2].entries()) {
    const measured = native.actual.voltages.map(v => v[device]!);
    const samples = scopes[panel]!.samples;
    expect(samples.at(-1)!.values[0]).toBeCloseTo(measured.at(-1)!, 10);
    expect(Math.min(...samples.map(s => s.minimum[0]!))).toBeCloseTo(Math.min(...measured), 10);
    expect(Math.max(...samples.map(s => s.maximum[0]!))).toBeCloseTo(Math.max(...measured), 10);
  }
});
