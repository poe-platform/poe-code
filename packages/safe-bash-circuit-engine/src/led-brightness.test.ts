import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Flat interior pixel values measured from the live canvas at imposed LED currents.
test.each([
  [.0001, .01, 20], [.0002, .01, 55], [.001, .01, 137],
  [.002, .01, 172], [.003, .01, 193], [.005, .01, 219],
  [.009, .01, 249], [.01, .01, 255], [.02, .01, 255], [.001, .002, 219], [.001, 0, 255]
])("LED at %s A with %s A full brightness has measured intensity %s", (current, maximum, intensity) => {
  for (const source of [
    `<cir><LED x="100 100 180 100" mbc="${maximum}"/></cir>`,
    `162 100 100 180 100 2 default-led 1 0 0 ${maximum}`,
    `162 100 100 180 100 2 old-default-led 1 0 0 ${maximum}`,
    `162 100 100 180 100 1 2.1024259 1 0 0 ${maximum}`,
    `162 100 100 180 100 0 1 0 0 ${maximum}`
  ]) {
    const circuit = parseCircuit(source), state = new CircuitSimulation(circuit).snapshot();
    const svg = renderCircuit(circuit, { ...state, elements: [{ ...state.elements[0]!, current: current! }] });
    expect(svg).toContain(`fill="rgb(${intensity},0,0)"`);
  }
});

test.each([-.01, 0, .00001])("LED at %s A does not glow", current => {
  const circuit = parseCircuit("162 0 0 80 0 0 1 0 0"), state = new CircuitSimulation(circuit).snapshot();
  const svg = renderCircuit(circuit, { ...state, elements: [{ ...state.elements[0]!, current }] });
  expect(svg).not.toContain('opacity="0.15"');
  expect(svg).not.toContain('fill="rgb(');
});

test("a negative LED brightness setting stays dark, matching the live import", () => {
  const circuit = parseCircuit('<cir><LED x="0 0 80 0" mbc="-1"/></cir>'), state = new CircuitSimulation(circuit).snapshot();
  const svg = renderCircuit(circuit, { ...state, elements: [{ ...state.elements[0]!, current: .001 }] });
  expect(svg).not.toContain('fill="rgb(');
});

test("LED full-brightness current is validated in both formats", () => {
  for (const value of ["NaN", "Infinity"]) {
    expect(() => parseCircuit(`<cir><LED x="0 0 80 0" mbc="${value}"/></cir>`)).toThrow();
    expect(() => parseCircuit(`162 0 0 80 0 2 default-led 1 0 0 ${value}`)).toThrow();
  }
});
