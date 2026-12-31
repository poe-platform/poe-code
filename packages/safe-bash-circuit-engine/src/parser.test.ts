import { expect, test } from "vitest";
import { parseCircuit } from "./index.js";

test("reads Falstad headers, whitespace, values and saved state", () => {
  const circuit = parseCircuit("$ 1 0.000005 10 50 5 50\r\nr\t0 0 80 0 0 1000\nc 80 0 80 80 0 1e-6 2\ng 80 80 80 96 0\no 1 64 0 35 5 0.1 0\n");
  expect(circuit.timeStep).toBe(5e-6);
  expect(circuit.elements.map(e => e.kind)).toEqual(["resistor", "capacitor", "ground"]);
  expect(circuit.elements[1]!.params).toEqual([1e-6, 2, 0, .001]);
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

test("missing input does not masquerade as an intentionally empty circuit", () => {
  expect(() => parseCircuit(" \n\t")).toThrow("circuit contains no elements");
  expect(() => parseCircuit("# just a comment")).toThrow("circuit contains no elements");
});

test("preserves escaped text without treating it as electrical data", () => {
  const circuit = parseCircuit(String.raw`x 0 0 80 0 4 24 A\s&\sB`);
  expect(circuit.elements[0]!.label).toBe("A & B");
});

test.each([
  [String.raw`Phase\sA`, "Phase A"],
  [String.raw`JK\q00:\sNo\sChange`, "JK=00: No Change"],
  [String.raw`a\pb\qc\nnext\rline\\end`, "a+b=c\nnext\rline\\end"],
  ["100% A%20B", "100% A%20B"]
])("decodes Falstad text escapes without URL decoding: %s", (encoded, expected) => {
  expect(parseCircuit(`x 0 0 80 0 4 16 ${encoded}`).elements[0]!.label).toBe(expected);
});

test("legacy text without the escape flag preserves literal backslashes", () => {
  expect(parseCircuit(String.raw`x 0 0 80 0 0 16 Phase\sA`).elements[0]!.label).toBe(String.raw`Phase\sA`);
});

test.each([["%2b", "+"], ["%2B", "+"], ["a%2bb", "a+b"], ["A+B", "A B"],
  ["%2b+A", "+ A"], ["A%20B", "A%20B"], ["%3Cscript%3E", "%3Cscript%3E"]])("legacy annotation plus encoding matches live Falstad: %s", (encoded, expected) => {
  // The public opint.txt uses this annotation with %2b for its positive input.
  expect(parseCircuit(`x 41 105 60 111 0 24 ${encoded}`).elements[0]!.label).toBe(expected);
});

test("modern and XML labels preserve percent-encoded plus strings", () => {
  expect(parseCircuit("x 48 80 64 80 4 24 %2b").elements[0]!.label).toBe("%2b");
  expect(parseCircuit('<cir><x x="48 80 64 80" te="%2b"/></cir>').elements[0]!.label).toBe("%2b");
});

test.each(["0 1 0 0", "1 2.1024259 1 0 0 0.01", "2 old-default-led 1 0 0 0.01"])("LED model fields preserve the RGB channels: %s", fields => {
  expect(parseCircuit(`162 480 88 528 88 ${fields}`).elements[0]!.params).toEqual([2.1024259, 1, 0, 0]);
});

test.each(["R", "v"])("abbreviated legacy %s sources retain the default DC supply", type => {
  // grid.txt contains exactly: R 272 64 272 16 0
  const circuit = parseCircuit(`${type} 272 64 272 16 0`);
  expect(circuit.elements[0]!.params).toEqual([0, 40, 5, 0, 0, .5]);
});
