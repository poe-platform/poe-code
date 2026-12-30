import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

test.each([[0, 1], [1, 5], [2, 9]])("ternary position %s interpolates custom rails to %s V in both formats", (position, voltage) => {
  for (const source of [
    `L 0 0 -64 0 1 ${position} false 9 1`,
    `<cir><L x="0 0 -64 0" f="1" p="${position}" hi="9" lo="1"/></cir>`
  ]) {
    const circuit = parseCircuit(source), state = new CircuitSimulation(circuit).step();
    expect(state.elements[0]!.voltage).toBe(voltage);
    expect(renderCircuit(circuit, state)).toContain(`>${position}</text>`);
  }
});

test.each([-1, 1.5, 3])("ternary inputs reject invalid position %s", position => {
  expect(() => parseCircuit(`L 0 0 -64 0 1 ${position} false 5 0`)).toThrow("logic input");
});

test("binary inputs still reject position 2", () => {
  expect(() => parseCircuit("L 0 0 -64 0 0 2 false 5 0")).toThrow("logic input");
});

test.each([[0, 0, "L"], [0, 1, "H"], [2, 0, "0"], [2, 1, "1"], [1, 2, "2"], [3, 2, "2"]])(
  "input flags %s display position %s as %s independently of voltage", (flags, position, label) => {
    const circuit = parseCircuit(`L 0 0 -64 0 ${flags} ${position} false 2 1`);
    expect(renderCircuit(circuit, new CircuitSimulation(circuit).step())).toContain(`>${label}</text>`);
  }
);

// Live canvas measurements on either side of the switching boundaries.
// Ternary outputs switch strictly above half/one-and-a-half times th;
// binary outputs switch at th, including equality.
test.each([
  [0, 2.4999, 2.5, "L"], [0, 2.5, 2.5, "H"], [0, 2.5001, 2.5, "H"],
  [2, 2.4999, 2.5, "0"], [2, 2.5, 2.5, "1"], [2, 2.5001, 2.5, "1"],
  [1, 1.2499, 2.5, "0"], [1, 1.25, 2.5, "0"], [1, 1.2501, 2.5, "1"],
  [1, 3.7499, 2.5, "1"], [1, 3.75, 2.5, "1"], [1, 3.7501, 2.5, "2"],
  [1, 1.2499, 1, "1"], [1, 2.4999, 1, "2"]
])("output flags %s at %s V with threshold %s display %s", (flags, voltage, threshold, label) => {
  for (const source of [
    `R 0 0 -64 0 0 0 40 ${voltage} 0\nM 0 0 64 0 ${flags} ${threshold}`,
    `<cir><R x="0 0 -64 0" maxv="${voltage}"/><M x="0 0 64 0" f="${flags}" th="${threshold}"/></cir>`
  ]) {
    const circuit = parseCircuit(source), state = new CircuitSimulation(circuit).step();
    const output = renderCircuit(circuit, state).split('data-element="1"')[1]!;
    expect(output).toContain(`>${label}</text>`);
  }
});
