import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Live XML imports and the Thevenin divider give 5 V / (100 Ω + 1 kΩ).
test.each([
  '<cir><R x="160 96 128 96" wf="0" maxv="5" ir="100"/><r x="160 96 256 96" r="1000"/><g x="256 96 256 128"/></cir>',
  '<cir><v x="160 192 160 96" wf="0" maxv="5" ir="100"/><r x="160 96 256 96" r="1000"/><w x="256 96 256 192"/><w x="256 192 160 192"/><g x="160 192 160 224"/></cir>'
])("source resistance produces the loaded terminal voltage", source => {
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  const state = sim.step();
  expect(state.elements[1]!.current).toBeCloseTo(5 / 1100, 12);
  expect(Math.abs(state.elements[0]!.voltage)).toBeCloseTo(50 / 11, 12);
  expect(Math.abs(state.elements[0]!.current)).toBeCloseTo(5 / 1100, 12);
  // The symbol labels the specified source voltage, not its loaded terminal value.
  expect(renderCircuit(circuit, state)).toContain('>5 V</text>');
});

test("finite source resistance allows two different rails on one node", () => {
  const circuit = parseCircuit('<cir><R x="160 96 128 96" maxv="5" ir="100"/><R x="160 96 160 64" maxv="2" ir="200"/><r x="160 96 256 96" r="1000"/><g x="256 96 256 128"/></cir>');
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.voltage).toBeCloseTo(3.75, 12);
  expect(Math.abs(state.elements[0]!.current)).toBeCloseTo(.0125, 12);
  expect(Math.abs(state.elements[1]!.current)).toBeCloseTo(.00875, 12);
  expect(state.elements[2]!.current).toBeCloseTo(.00375, 12);
});

test("source resistance supplies the RC time constant without the ideal-loop workaround", () => {
  const circuit = parseCircuit('<cir ts="0.00001"><R x="0 0 -32 0" maxv="5" ir="1000"/><c x="0 0 0 80" c="0.000001"/><g x="0 80 0 112"/></cir>');
  const sim = new CircuitSimulation(circuit);
  expect(sim.step().elements[1]!.voltage).toBeCloseTo(5 * 5 / 1005, 12);
  expect(sim.advance(.00099).elements[1]!.voltage).toBeCloseTo(5 * (1 - Math.exp(-.000995 / .001)), 4);
});

test.each(['-1', 'NaN', 'Infinity'])("invalid source resistance %s is rejected", resistance => {
  expect(() => parseCircuit(`<cir><R x="0 0 -32 0" ir="${resistance}"/></cir>`)).toThrow(/resistance|finite/);
});
