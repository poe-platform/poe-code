import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

for (const kind of ["capacitor", "inductor"]) for (const sign of [1, -1])
  test(`adaptive ${kind} relaxation preserves polarity ${sign} and loses energy`, () => {
    const passive = kind === "capacitor"
      ? `<c x="0 0 0 40" c="1e-6" vd="${sign}"/>`
      : `<l x="0 0 0 40" l="1" i="${sign * .001}"/>`;
    const circuit = parseCircuit(`<cir f="64" ts=".01" mts="1e-10"><r x="0 0 0 40" r="1000"/>${passive}<g x="0 40 0 80"/></cir>`);
    const simulation = new CircuitSimulation(circuit);
    let previous = kind === "capacitor" ? sign : sign * .001;
    // Both passive equations are x'=-x/(1ms). Their exact solutions preserve
    // polarity and monotonically lose energy, independently of simulator.
    for (let step = 0; step < 128; step++) {
      const state = simulation.step();
      const value = kind === "capacitor" ? state.elements[1]!.voltage : state.elements[1]!.current;
      expect(sign * value).toBeGreaterThanOrEqual(0);
      expect(Math.abs(value)).toBeLessThanOrEqual(Math.abs(previous) * (1 + 1e-12));
      previous = value;
    }
  });
