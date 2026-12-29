import { expect, test } from "vitest";
import { parseCircuit } from "./index.js";

test("reads Falstad headers, whitespace, values and saved state", () => {
  const circuit = parseCircuit("$ 1 0.000005 10 50 5 50\r\nr\t0 0 80 0 0 1000\nc 80 0 80 80 0 1e-6 2\ng 80 80 80 96 0\no 1 64 0 35 5 0.1 0\n");
  expect(circuit.timeStep).toBe(5e-6);
  expect(circuit.elements.map(e => e.kind)).toEqual(["resistor", "capacitor", "ground"]);
  expect(circuit.elements[1]!.params).toEqual([1e-6, 2]);
});

test.each([
  ["r 0 0 80 0 0 -1", "positive resistance"],
  ["r 0 0 80 0 0 NaN", "finite number"],
  ["r 0 0", "coordinates"],
  ["999 0 0 80 0 0", "unsupported element"],
  ["$ 1 0 10 50 5", "time step"],
  ["r 0 0 80 0 0 1000\nr 0 Infinity 80 0 0 1000", "line 2"],
])("rejects malformed circuit %s", (source, message) => {
  expect(() => parseCircuit(source)).toThrow(message);
});

test("bounds input and element counts before solving", () => {
  expect(() => parseCircuit("r 0 0 80 0 0 1", { maxInputBytes: 3 })).toThrow("input byte limit");
  expect(() => parseCircuit("r 0 0 80 0 0 1", { maxElements: 0 })).toThrow("element limit");
});

test("preserves escaped text without treating it as electrical data", () => {
  const circuit = parseCircuit("x 0 0 80 0 4 24 A%20%26%20B");
  expect(circuit.elements[0]!.label).toBe("A & B");
});
