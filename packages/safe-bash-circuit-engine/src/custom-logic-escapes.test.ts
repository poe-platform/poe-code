import { parseXml } from "@poe-code/xml-ast";
import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Recorded by compiling and executing the unmodified CustomLogicModel codec at
// https://github.com/sharpie7/circuitjs1/blob/dd47cf43a1baa91e2d6ae0f5884ccf0f589989bf/src/com/lushprojects/circuitjs1/client/CustomLogicModel.java
// These are codec outputs, not measurements from a native simulator run.
const nativeLabels = [
  ["probe", "probe"],
  [String.raw`two\swords`, "two words"],
  [String.raw`A\pB`, "A+B"],
  [String.raw`A\qB`, "A=B"],
  [String.raw`back\\slash`, String.raw`back\slash`],
  [String.raw`hash\htag`, "hash#tag"],
  [String.raw`amp\atag`, "amp&tag"],
  [String.raw`two\\swords`, String.raw`two\swords`],
  [String.raw`μ\slogic`, "μ logic"],
  [String.raw`line\nbreak`, "line\nbreak"],
  [String.raw`carriage\rreturn`, "carriage\rreturn"]
] as const;

test.each(nativeLabels)("decodes native custom logic pin labels %s", (escaped, decoded) => {
  const circuit = parseCircuit(`! probe 0 ${escaped} ${escaped} probe A\\qA\n208 320 240 352 240 0 probe 0`);
  expect(circuit.elements[0]).toMatchObject({
    kind: "custom-logic", label: "probe",
    customLogic: { inputs: [decoded], outputs: [decoded], rules: [["A", "A"]] }
  });
});

test.each([
  [String.raw`hash\htag`, String.raw`amp\atag`, "hash#tag", "amp&tag", "hash#tag", "amp&amp;tag"],
  [String.raw`amp\atag`, String.raw`hash\htag`, "amp&tag", "hash#tag", "amp&amp;tag", "hash#tag"],
  [String.raw`hash\\htag`, String.raw`amp\\atag`, String.raw`hash\htag`, String.raw`amp\atag`, String.raw`hash\htag`, String.raw`amp\atag`]
])("preserves legacy and XML labels through SVG text: %s / %s", (input, output, expectedInput, expectedOutput, xmlInput, xmlOutput) => {
  const sources = [
    `! probe 0 ${input} ${output} probe A\\qA\n208 320 240 352 240 0 probe 0`,
    `<cir><clm nm="probe" in="${xmlInput}" o="${xmlOutput}">A=A</clm><cl x="320 240 352 240" mo="probe"/></cir>`
  ];
  for (const source of sources) {
    const circuit = parseCircuit(source);
    expect(circuit.elements[0]!.customLogic).toMatchObject({ inputs: [expectedInput], outputs: [expectedOutput] });
    const state = new CircuitSimulation(circuit).step();
    const tree = parseXml(renderCircuit(circuit, state));
    const drawing = tree.children.find(element => element.name === "g")!;
    const chip = drawing.children.find(element => element.attributes.some(attribute => attribute.name === "data-element" && attribute.value === "0"))!;
    expect(chip.children.filter(element => element.name === "text").map(element => element.text)).toEqual([expectedInput, expectedOutput]);
  }
});
