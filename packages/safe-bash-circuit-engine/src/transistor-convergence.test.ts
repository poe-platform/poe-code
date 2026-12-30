import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

test("unchanged Schmitt trigger crosses both hysteresis thresholds over two periods", () => {
  const simulation = new CircuitSimulation(parseCircuit("$ 1 5.0E-6 16.13 50 5.0 50\nr 192 32 192 96 0 500.0\nr 192 96 336 96 0 100.0\nw 336 96 336 144 0\nt 336 144 416 144 0 1 0.5820470981894252 0.631962165475968 100.0\nt 128 144 192 144 0 1 -1.8901554514017818 -0.6779682779383932 100.0\nw 192 96 192 128 0\nw 416 128 416 96 0\nw 192 32 416 32 0\nr 416 32 416 96 0 500.0\nw 192 160 192 192 0\nw 192 192 416 192 0\nw 416 160 416 192 0\nw 336 144 336 208 0\nr 336 208 336 272 0 300.0\nr 192 192 192 272 0 100.0\nw 192 272 336 272 0\nR 192 32 128 32 0 0 40.0 5.0 0.0 0.0 0.5\ng 192 272 192 320 0\nR 64 144 32 144 0 1 2000.0 0.2 0.0 0.0 0.5\np 128 144 128 272 0\nw 128 272 192 272 0\nv 64 144 128 144 0 1 40.0 2.0 2.0 0.0 0.5\nO 416 96 464 96 0\nx 201 151 223 155 0 16 Q1\nx 425 151 447 155 0 16 Q2\no 19 64 0 38 5.0 9.765625E-5 0 -1 in\no 22 64 0 34 5.0 9.765625E-5 1 -1 out\no 19 64 0 226 5.0 6.4 2 22 out vs in\n"));
  // Settled low/high plateaus measured in the live simulator over both cycles.
  for (const [duration, output] of [[.016, .9493759178348067], [.009, 5], [.016, .9493759178348067], [.009, 5]]) {
    const state = simulation.advance(duration!);
    expect(state.elements.flatMap(e => e.voltages).every(Number.isFinite)).toBe(true);
    expect(state.elements[22]!.voltage).toBeCloseTo(output!, 6);
  }
});
