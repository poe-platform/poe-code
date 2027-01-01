import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

test.each(["light", "dark"] as const)("%s IC terminal borders follow their own signals", theme => {
  const circuit = parseCircuit(`163 160 272 208 272 0 10 5 0 0 0 0 0 0 0 0 0
R 160 304 112 304 0 0 40 5 0
L 480 336 480 368 0 1 false 5 0`);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.voltages).toContain(0);
  expect(state.elements[0]!.voltages).toContain(5);
  const root = parseXml(renderCircuit(circuit, state, { theme }));
  const chip = root.children.flatMap(e => e.children)
    .find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
  const inherited = chip.attributes.find(a => a.name === "stroke")!.value;
  const terminals = chip.children.filter(e => e.name === "circle");
  expect(terminals).toHaveLength(12);
  for (const terminal of terminals) {
    const x = terminal.attributes.find(a => a.name === "cx")!.value;
    const y = terminal.attributes.find(a => a.name === "cy")!.value;
    const lead = chip.children.find(e => e.name === "path"
      && e.attributes.some(a => a.name === "d" && a.value.startsWith(`M${x} ${y}L`)))!;
    const border = terminal.attributes.find(a => a.name === "stroke")?.value ?? inherited;
    expect(border).toBe(lead.attributes.find(a => a.name === "stroke")!.value);
  }
});
