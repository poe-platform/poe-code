import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Original numeric dumps and their live public API exports describe the same circuit.
test.each([
  ["82 0 0 -32 0 0 0 40 5\n114 0 0 80 0 0 1000\n103 80 0 80 32 0", "<cir f=\"0\" ts=\"0.000005\" ic=\"1.0312258501325766\" cb=\"50\" pb=\"50\" vr=\"5\" mts=\"5e-11\">\n  <R x=\"0 0 -32 0\" f=\"0\" wf=\"0\" maxv=\"5\"/>\n  <r x=\"0 0 80 0\" f=\"0\" r=\"1000\"/>\n  <g x=\"80 0 80 32\" f=\"0\"/>\n</cir>\n"],
  ["118 0 80 0 0 0 1 100 5\n114 0 0 80 0 0 1000\n119 80 0 80 80 0\n119 80 80 0 80 0", "<cir f=\"0\" ts=\"0.000005\" ic=\"1.0312258501325766\" cb=\"50\" pb=\"50\" vr=\"5\" mts=\"5e-11\">\n  <v x=\"0 80 0 0\" f=\"0\" wf=\"1\" fr=\"100\" maxv=\"5\"/>\n  <r x=\"0 0 80 0\" f=\"0\" r=\"1000\"/>\n  <w x=\"80 0 80 80\" f=\"0\"/>\n  <w x=\"80 80 0 80\" f=\"0\"/>\n</cir>\n"],
  ["83 0 0 80 0 0 0 false 0 2\n82 0 0 -32 0 0 0 40 5\n114 80 -16 160 -16 0 1000\n103 160 -16 160 16 0", "<cir f=\"0\" ts=\"0.000005\" ic=\"1.0312258501325766\" cb=\"50\" pb=\"50\" vr=\"5\" mts=\"5e-11\">\n  <S x=\"0 0 80 0\" f=\"0\" li=\"0\" th=\"2\" p=\"0\"/>\n  <R x=\"0 0 -32 0\" f=\"0\" wf=\"0\" maxv=\"5\"/>\n  <r x=\"80 -16 160 -16\" f=\"0\" r=\"1000\"/>\n  <g x=\"160 -16 160 16\" f=\"0\"/>\n</cir>\n"],
  ["00118 0 80 0 0 0 0 40 5\n114 0 0 0 80 0 1000", "<cir f=\"0\" ts=\"0.000005\" ic=\"1.0312258501325766\" cb=\"50\" pb=\"50\" vr=\"5\" mts=\"5e-11\">\n  <v x=\"0 80 0 0\" f=\"0\" wf=\"0\" maxv=\"5\"/>\n  <r x=\"0 0 0 80\" f=\"0\" r=\"1000\"/>\n</cir>\n"]
])("numeric legacy record %s retains terminals and electrical behavior", (source, exported) => {
  const circuit = parseCircuit(source!), reference = parseCircuit(exported!);
  expect(circuit.elements).toHaveLength(reference.elements.length);
  reference.elements.forEach((element, i) => {
    expect(elementPins(circuit.elements[i]!)).toEqual(elementPins(element));
    expect(circuit.elements[i]!.kind).toBe(element.kind);
  });
  const actual = new CircuitSimulation(circuit).advance(.00002), expected = new CircuitSimulation(reference).advance(.00002);
  expect(actual).toEqual(expected);
});

test("numeric adjustment records preserve the circuit and carry no electrical branches", () => {
  const circuit = parseCircuit("$ 1 .000005 1 50 5\nr 0 0 80 0 0 1000\n38 0 0 1 101 Resistance");
  expect(circuit.elements).toHaveLength(1);
  expect(circuit.elements[0]!.kind).toBe("resistor");
});

test.each(["65536", "65618", "1e2", "128", "36"])("numeric code %s does not alias another record or header", code => {
  expect(() => parseCircuit(`${code} 0 0 80 0 0 1000`)).toThrow("unsupported element");
});

test("numeric code 32 declares a transistor model without creating an electrical element", () => {
  const circuit = parseCircuit("32 early 0 1e-13 0 0 1.5 0 0 2 1 1 .02 0 1\nr 0 0 80 0 0 1000");
  expect(circuit.elements).toHaveLength(1);
  expect(circuit.elements[0]!.kind).toBe("resistor");
});
