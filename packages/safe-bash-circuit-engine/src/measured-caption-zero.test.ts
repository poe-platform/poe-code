import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Public canvas/API controls at a driven terminal show zero strictly below
// 1e-14 V/A. Keep the electrical state and configured component values intact.
for (const type of ["O", "p"]) test.each([
  [1e-15, "0 V"], [-1e-15, "0 V"],
  [9.99e-15, "0 V"], [-9.99e-15, "0 V"],
  [1e-14, "1.00e-14 V"], [-1e-14, "-1.00e-14 V"],
  [1e-9, "1 nV"], [-1e-9, "-1 nV"]
] as const)(`${type} measured caption for %s V`, (voltage, caption) => {
  const circuit = parseCircuit(`${type} 160 96 96 96 1\nR 160 96 160 48 0 0 40 ${voltage}\ng 96 96 96 128 0`);
  const state = new CircuitSimulation(circuit).step();
  const root = parseXml(renderCircuit(circuit, state));
  const probe = root.children.flatMap(e => e.children).find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
  expect(probe.children.find(e => e.name === "text")!.text).toBe(caption);
  expect(state.elements[0]!.voltage).toBe(voltage);
  expect(circuit.elements[1]!.params[2]).toBe(voltage);
});

test.each([1e-15, -1e-15, 9.99e-15, -9.99e-15])("current source %s A displays zero without rounding the solved current", current => {
  const circuit = parseCircuit(`i 160 96 160 192 0 ${current}\nr 160 96 256 96 0 1000\nw 256 96 256 192 0\nw 256 192 160 192 0\ng 160 192 160 224 0`);
  const simulation = new CircuitSimulation(circuit), state = simulation.step();
  const root = parseXml(renderCircuit(circuit, state));
  const source = root.children.flatMap(e => e.children).find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
  expect(source.children.find(e => e.name === "text")!.text).toBe("0 A");
  expect(state.elements[0]!.current).toBe(current);
  expect(circuit.elements[0]!.params[0]).toBe(current);
});

test("tiny configured capacitance retains its value in the caption", () => {
  const circuit = parseCircuit("c 0 0 96 0 0 1e-15 0\ng 0 0 0 32 0\nr 96 0 0 0 0 1000");
  expect(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot())).toContain(">1.00e-15 F</text>");
});
