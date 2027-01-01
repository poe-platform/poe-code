import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import controls from "./analog-switch-initial-native.json" with { type: "json" };

// Public UI screenshots show the initial contact before the first solve. The
// first two public API steps separately establish control-dependent behavior.
test.each(controls)("$name renders the imported contact before following its control", ({ source, frames }) => {
  const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
  const element = circuit.elements[0]!, side = element.flags & 4 ? -1 : 1;
  const initialContact = element.type === "160" ? -16 * side : 0;
  expect(renderCircuit(circuit, simulation.snapshot())).toContain(`<path d="M14 0L50 ${initialContact}"/>`);
  for (const frame of frames.slice(1)) {
    const state = simulation.step();
    frame.v.forEach((pins, index) => pins.forEach((voltage, pin) => {
      expect(state.elements[index]!.voltages[pin]).toBeCloseTo(voltage, 10);
    }));
    const closed = (frame.v[0]!.at(-1)! >= 1.25) !== !!(element.flags & 1);
    const contact = element.type === "160" ? (closed ? -16 : 16) * side : closed ? 0 : -12 * side;
    expect(renderCircuit(circuit, state)).toContain(`<path d="M14 0L50 ${contact}"/>`);
  }
});

test("unchanged public voltage inverter starts with all four analog contacts closed", () => {
  const circuit = parseCircuit("$ 1 5.0E-6 3.5 62 5.0\n159 176 112 272 112 0\n159 272 112 368 112 0\nc 272 112 272 208 0 1.0E-5 0\n159 176 208 272 208 0\n159 272 208 368 208 0\ng 368 112 368 144 0\nc 368 208 368 304 0 1.0E-5 0\ng 368 304 368 320 0\ng 176 208 176 240 0\nR 176 112 128 112 0 0 40.0 5.0 0.0\nw 224 128 224 224 0\nw 320 128 320 224 0\nw 224 224 224 288 0\nw 320 224 320 288 0\nI 224 288 320 288 0\nR 224 288 128 288 1 2 400.0 2.5 2.5\nw 368 208 432 208 0\nr 432 208 432 304 0 30000.0\ng 432 304 432 320 0\nO 432 208 496 208 1\n");
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg.split('<path d="M30 0L66 0"/>')).toHaveLength(5);
});
