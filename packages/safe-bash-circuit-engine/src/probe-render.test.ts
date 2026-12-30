import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// The live renderer interprets flag 1 as show voltage and flag 2 as a meter body.
test.each([0, 1, 2, 3])("differential probe display flags %s preserve its open leads or voltmeter", flags => {
  for (const xml of [false, true]) {
    const circuit = parseCircuit(xml
      ? `<cir><p x="0 0 160 0" f="${flags}" me="0" sc="0" re="0"/><R x="0 0 -32 0" maxv="5"/><R x="160 0 192 0" maxv="2"/></cir>`
      : `p 0 0 160 0 ${flags}\nR 0 0 -32 0 0 0 40 5\nR 160 0 192 0 0 0 40 2`);
    const state = new CircuitSimulation(circuit).step(), svg = renderCircuit(circuit, state);
    const body = parseXml(svg).children.flatMap(node => node.children).find(node => node.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
    const labels = body.children.filter(node => node.name === "text").map(node => node.text);
    expect(labels).toEqual(flags & 1 ? ["3 V"] : []);
    const shape = body.children.find(node => node.name === "g")!;
    expect(shape.children.some(node => node.name === "circle")).toBe(!!(flags & 2));
    if (!flags) {
      const paths = shape.children.filter(node => node.name === "path").map(node => node.attributes.find(a => a.name === "d")!.value);
      expect(paths).toEqual(["M0 0H16", "M144 0H160"]);
    }
    expect(state.elements[0]!.current).toBe(0);
    expect(state.elements[0]!.voltage).toBe(3);
  }
});

test.each([0, 1, 2, 3])("single-ended output display flags %s select out or its voltage", flags => {
  const circuit = parseCircuit(`O 0 0 80 0 ${flags}\nR 0 0 -32 0 0 0 40 5`);
  const svg = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step()));
  const output = svg.children.flatMap(node => node.children).find(node => node.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
  expect(output.children.find(node => node.name === "text")!.text).toBe(flags & 1 ? "5 V" : "out");
});
