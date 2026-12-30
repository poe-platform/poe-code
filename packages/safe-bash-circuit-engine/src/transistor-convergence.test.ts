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

test("unchanged Joule thief recovers saturation and continues switching", () => {
  const simulation = new CircuitSimulation(parseCircuit("$ 1 5e-9 6.450009306485578 52 1 66\nT 288 192 336 224 6 4.0000000000000003e-7 6 0.0008897636271907768 -0.08891607989108269 0.999\nt 336 256 368 256 0 1 0.40715470517629976 0.6880879736516619 100\nw 368 224 368 240 0\nr 288 192 288 160 0 1000\nw 288 224 288 256 0\nw 368 272 368 288 0\nw 368 288 224 288 0\nw 288 160 192 160 0\nw 416 288 368 288 0\nv 192 288 192 160 0 0 40 1.5 0 0 0.5\nc 224 288 224 192 0 1e-7 -0.4940116811755582\nw 192 288 224 288 0\nw 224 192 288 192 0\nr 288 256 336 256 0 10\nc 416 224 416 288 0 0.00001 1.8817953335129698\nd 368 224 416 224 1 0.805904783\nw 416 224 480 224 0\nw 480 288 416 288 0\nw 288 160 336 160 0\nw 336 160 336 192 0\nw 336 224 368 224 0\n162 480 224 480 288 1 2.1024259 1 0 0 0.01\no 9 8 0 4355 2.5 0.4 0 2 9 3\no 14 8 0 4355 5 0.4 1 2 14 3\no 21 8 0 4099 5 0.1 2 2 21 3\n"), { maxWork: 1e12 });
  let conducting = false, transitions = 0;
  for (let step = 1; step <= 10000; step++) {
    const state = simulation.step();
    const transistor = state.elements[1]!;
    const next = transistor.voltages[1]! < .1;
    if (next !== conducting) transitions++;
    conducting = next;
    if (step === 255) {
      // Live Falstad enters saturation here; previously Newton stalled.
      expect(transistor.voltages[0]!).toBeGreaterThan(.65);
      expect(transistor.voltages[1]!).toBeLessThan(.05);
    }
    expect(state.elements.flatMap(e => [...e.voltages, ...e.currents]).every(Number.isFinite)).toBe(true);
  }
  expect(transitions).toBeGreaterThan(20);
  expect(simulation.snapshot().elements[21]!.current).toBeGreaterThan(.01);
});
