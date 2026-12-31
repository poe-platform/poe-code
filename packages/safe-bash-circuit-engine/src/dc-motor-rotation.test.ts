import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import native from "./dc-motor-rotation.native.json" with { type: "json" };

test.each(native.cases)("DC motor displayed rotation matches native: $name", entry => {
  const circuit = parseCircuit(entry.source);
  const simulation = new CircuitSimulation(circuit);
  const initialAngle = simulation.snapshot().elements[0]!.rotorAngle!;
  let step = 0;
  for (const frame of entry.frames) {
    while (step < frame.step) { simulation.step(); step++; }
    const state = simulation.snapshot(), motor = state.elements[0]!;
    // Normalize native's opposite mechanical sign and ignore initial rotor phase.
    const rotation = (entry.initialAngle - frame.angle) * entry.gearRatio;
    expect(motor.current).toBeCloseTo(frame.current, 10);
    expect(motor.voltage).toBeCloseTo(frame.voltage, 10);
    expect(motor.angularVelocity).toBeCloseTo(-frame.speed, 10);
    expect(motor.rotorAngle! - initialAngle).toBeCloseTo(rotation, 10);
    const svg = renderCircuit(circuit, state);
    const degrees = Number(svg.match(/data-motor-rotor="true" transform="rotate\(([-\d.]+)/)?.[1]);
    expect(degrees).toBeCloseTo((initialAngle + rotation) * 180 / Math.PI, 3);
  }
});
