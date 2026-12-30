import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Terminal currents measured through the documented live CircuitJS1 API.
test.each([
  [-5.8, -11.405610107520928], [-5.6, -.005], [-5.4, -.000002363188797667673],
  [-1, -1.7143528123833883e-7], [0, 0], [.3, .0000564163578390794],
  [.6, .018678470990546998], [.8, .8921274975352058]
])("legacy Zener at %s V matches its measured current", (voltage, current) => {
  const circuit = parseCircuit(`z 160 160 240 160 1 0.805904783 5.6\nR 160 160 160 128 0 0 40 ${voltage}\ng 240 160 240 192 0`);
  const state = new CircuitSimulation(circuit).advance(.0001);
  expect(state.elements[0]!.current).toBeCloseTo(current, 10);
});

test("unchanged public Zener reference regulates its output", () => {
  const circuit = parseCircuit("$ 1 5.0E-6 10.20027730826997 54 5.0 50\nR 272 160 224 160 0 1 40.0 1.0 6.7 0.0 0.5\nz 336 288 336 160 1 0.805904783 5.6\ng 336 288 336 304 0\nw 336 160 416 160 0\nr 416 160 416 288 0 10000.0\ng 416 288 416 304 0\nr 272 160 336 160 0 500.0\no 0 64 0 34 10.0 0.003125 0 -1 in\no 4 64 0 34 10.0 3.90625E-4 1 -1 out\no 1 64 0 35 10.0 0.00625 2 -1 zener\n");
  const state = new CircuitSimulation(circuit).advance(.025);
  expect(state.elements[4]!.voltage).toBeGreaterThan(5.5);
  expect(state.elements[4]!.voltage).toBeLessThan(5.6);
  expect(renderCircuit(circuit, state)).toContain("Zener");
});

test.each(["0", "-1", "NaN"])("rejects invalid Zener breakdown %s", voltage => {
  expect(() => parseCircuit(`z 0 0 64 0 1 0.8 ${voltage}`)).toThrow();
});

test.each([
  [-5.93, -.42962053230799563], [-5.6, -.004576658079153302],
  [-5.4, -.0000023630886779872696], [0, 0], [.6, .016001831702349294], [1.23, .8633878069469627]
])("XML Zener with saved series resistance at %s V", (voltage, current) => {
  const circuit = parseCircuit(`<cir><dm nm="zener-r" f="0" is="1.714352819e-7" rs="0.5" n="2" bv="5.6"/><z x="160 160 240 160" f="1" mo="zener-r"/><R x="160 160 160 128" maxv="${voltage}"/><g x="240 160 240 192"/></cir>`);
  expect(new CircuitSimulation(circuit).advance(.0001).elements[0]!.current).toBeCloseTo(current, 9);
});

test("XML built-in Zener and legacy named model both import", () => {
  for (const source of ['<cir><z x="0 0 64 0" mo="default-zener"/></cir>', 'z 0 0 64 0 2 default-zener']) {
    expect(parseCircuit(source).elements[0]!.params.slice(0, 2)).toEqual([.805904783, 5.6]);
  }
});

test.each(['is="0"', 'n="0"', 'rs="-1"', 'bv="0"', 'extra="1"'])("rejects invalid custom Zener model %s", attributes => {
  expect(() => parseCircuit(`<cir><dm nm="bad" ${attributes}/><z x="0 0 64 0" mo="bad"/></cir>`)).toThrow();
});
