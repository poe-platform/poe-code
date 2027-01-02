import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./adaptive-minimum.native.json" with { type: "json" };

// CircuitJS118 first import frames, recorded 2026-12-31; native module SHA256:
// bdb7c1c0545de3857b25fdf52e97dd110a5fd555da5c3d85a5cedbede3625ffa.
// Two timestep/minimum pairs, adjacent floating-point minima, and low/high drives.
// Passive branches cover trapezoidal/backward-Euler capacitors (with/without ESR)
// and inductors, plus fixed-step controls. Later browser batch growth is excluded.
for (const row of controls.filter(row => !row.name.startsWith("passive-adaptive"))) for (const method of ["step", "advance"] as const) {
  // advance clips its first timestep; passive retry histories require the recorded full step.
  if (method === "advance" && row.indices.length > 1) continue;
  test(`minimum timestep ${row.name}: ${method}`, () => {
    const simulation = new CircuitSimulation(parseCircuit(row.source));
    const state = method === "step" ? simulation.step() : simulation.advance(row.time);
    expect(state.time).toBe(row.time);
    for (const [pin, index] of row.indices.entries()) {
      expect(Math.abs(state.elements[index]!.voltages[0]! - row.v[pin]!)).toBeLessThan(1e-10);
      expect(Math.abs(state.elements[index]!.current - row.i[pin]!)).toBeLessThan(1e-12);
    }
  });
}

// Adaptive accuracy control can refine the captured step. Preserve the native
// fixtures, but test charge/flux at the actual accepted times in these islands.
for (const row of controls.filter(row => row.name.startsWith("passive-adaptive")))
  test(`minimum timestep physical passives: ${row.name}`, () => {
    const circuit = parseCircuit(row.source), simulation = new CircuitSimulation(circuit);
    let previous = simulation.snapshot();
    for (const index of row.indices.slice(1)) {
      const element = circuit.elements[index]!, initial = previous.elements[index]!;
      expect(element.kind === "capacitor" ? initial.voltage : initial.current).toBe(element.params[1]);
    }
    // Observe both RL and RC relaxation, not a fixed count of adaptive steps.
    for (const target of [0.0022 / 330, 6800 * 2.2e-8]) {
      while (previous.time < target) {
        const state = simulation.step(), dt = state.time - previous.time;
        // Compare timestamps to avoid rounding a subtracted dt across its bound.
        expect(state.time).toBeGreaterThanOrEqual(previous.time + circuit.minimumTimeStep!);
        expect(state.time).toBeLessThanOrEqual(previous.time + circuit.timeStep);
        for (const index of row.indices.slice(1)) {
          const element = circuit.elements[index]!, old = previous.elements[index]!, now = state.elements[index]!;
          const backwardEuler = !!(element.flags & 2);
          const resistance = circuit.elements[index - 1]!.params[0]!;
          expect(Math.abs(2 - resistance * now.current - now.voltage)).toBeLessThan(1e-10);
          if (element.kind === "capacitor") {
            const series = element.params[2] ?? 0;
            const change = now.voltage - series * now.current - (old.voltage - series * old.current);
            const integrated = dt * (backwardEuler ? now.current : (now.current + old.current) / 2) / element.params[0]!;
            expect(Math.abs(change - integrated)).toBeLessThan(1e-11);
          } else {
            const integrated = dt * (backwardEuler ? now.voltage : (now.voltage + old.voltage) / 2) / element.params[0]!;
            expect(Math.abs(now.current - old.current - integrated)).toBeLessThan(1e-12);
          }
        }
        previous = state;
      }
    }
  });
