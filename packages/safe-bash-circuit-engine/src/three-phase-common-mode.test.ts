import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import native from "./three-phase-common-mode.native.json" with { type: "json" };

test.each(native.cases)("three-phase native common-mode startup and Reset: $name", row => {
  const simulation = new CircuitSimulation(parseCircuit(row.source));
  for (const phase of ["startup", "reset"]) {
    if (phase === "reset") {
      const angle = simulation.snapshot().elements[0]!.rotorAngle;
      simulation.reset();
      expect(simulation.snapshot().elements[0]).toMatchObject({
        rotorAngle: angle, angularVelocity: 0, windingCharges: [0, 0, 0]
      });
    }
    const initialAngle = simulation.snapshot().elements[0]!.rotorAngle!;
    const nativeInitialAngle = phase === "startup" ? row.initialAngle : row.resetInitialAngle;
    const frames = phase === "startup" ? row.frames : row.resetFrames;
    let step = 0, maxCommonMode = 0;
    for (const frame of frames) {
      while (step < frame.step) {
        const previous = simulation.snapshot().elements[0]!;
        const motor = simulation.step(row.dt).elements[0]!;
        expect(motor.rotorAngle! - previous.rotorAngle!).toBeCloseTo(motor.angularVelocity! * row.dt, 12);
        for (let winding = 0; winding < 3; winding++) {
          expect(motor.windingCharges![winding]! - previous.windingCharges![winding]!)
            .toBeCloseTo(motor.currents[2 * winding]! * row.dt, 12);
        }
        step++;
      }
      const state = simulation.snapshot(), motor = state.elements[0]!;
      expect(state.time).toBeCloseTo(frame.step * row.dt, 12);
      expect(motor.angularVelocity).toBeCloseTo(-frame.speed, 9);
      expect(motor.rotorAngle! - initialAngle).toBeCloseTo(nativeInitialAngle - frame.angle, 9);
      for (const [pin, voltage] of frame.voltages.entries()) expect(motor.voltages[pin]).toBeCloseTo(voltage, 9);
      for (const [winding, current] of frame.currents.entries()) {
        expect(motor.currents[2 * winding]).toBeCloseTo(current, 9);
        expect(motor.currents[2 * winding + 1]).toBeCloseTo(-current, 9);
        expect(state.elements[1 + 3 * winding]!.current).toBeCloseTo(current, 9);
      }
      maxCommonMode = Math.max(maxCommonMode, Math.abs((motor.currents[0]! + motor.currents[2]! + motor.currents[4]!) / 3));
    }
    if (row.commonMode) expect(maxCommonMode).toBeGreaterThan(1e-4);
    else expect(maxCommonMode).toBeLessThan(1e-10);
  }
});
