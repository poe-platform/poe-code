import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./adaptive-minimum.native.json" with { type: "json" };

// CircuitJS118 first import frames, recorded 2026-12-31; native module SHA256:
// bdb7c1c0545de3857b25fdf52e97dd110a5fd555da5c3d85a5cedbede3625ffa.
// Two timestep/minimum pairs, adjacent floating-point minima, and low/high drives.
// Passive branches cover trapezoidal/backward-Euler capacitors (with/without ESR)
// and inductors, plus fixed-step controls. Later browser batch growth is excluded.
for (const row of controls) for (const method of ["step", "advance"] as const) {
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
