import { expect, test } from "vitest";
import { parseCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Measured by attaching distinct voltage rails at every candidate terminal in
// the public simulator. Pin order runs from the positive perpendicular side.
test.each([
  [2, [16, -16]],
  [3, [16, 0, -16]],
  [4, [32, 16, -16, -32]],
  [5, [32, 16, 0, -16, -32]],
  [6, [48, 32, 16, -16, -32, -48]],
  [7, [48, 32, 16, 0, -16, -32, -48]],
  [8, [64, 48, 32, 16, -16, -32, -48, -64]]
])("places %i gate inputs at Falstad terminal coordinates", (count, offsets) => {
  const gate = parseCircuit(`151 320 240 480 240 0 ${count} 0`).elements[0]!;
  expect(elementPins(gate)).toEqual([...offsets.map(offset => [320, 240 + offset]), [480, 240]]);
});

test("rotates compact gate inputs with their component", () => {
  const gate = parseCircuit("150 320 240 320 400 1 3 0").elements[0]!;
  expect(elementPins(gate)).toEqual([[312, 240], [320, 240], [328, 240], [320, 400]]);
});

test("keeps both differential probe terminals and one output probe terminal", () => {
  const circuit = parseCircuit("p 192 208 192 256 0\nO 432 192 496 192 0");
  expect(elementPins(circuit.elements[0]!)).toEqual([[192, 208], [192, 256]]);
  expect(elementPins(circuit.elements[1]!)).toEqual([[432, 192]]);
});

test.each([[0, 6], [2, 7], [4, 8], [6, 8]])("555 flag %i exposes %i public terminals", (flags, count) => {
  const timer = parseCircuit(`165 176 96 192 96 ${flags} 0`).elements[0]!;
  const pins = [[176, 128], [176, 192], [176, 224], [240, 64], [240, 256], [304, 160], [304, 128], [272, 256]];
  expect(elementPins(timer)).toEqual(pins.slice(0, count));
});

test("ring counter clock enable occupies its optional bottom terminal", () => {
  const counter = parseCircuit("163 368 320 384 320 2 10 0 0 0 0 0 0 0 5 0 0").elements[0]!;
  expect(elementPins(counter)).toHaveLength(13);
  expect(elementPins(counter)[12]).toEqual([432, 384]);
});
