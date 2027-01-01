import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import source from "./caption-association.json" with { type: "json" };

test("the internal 555 middle divider caption stays nearest its own resistor", () => {
  const circuit = parseCircuit(source), index = 3;
  const element = circuit.elements[index]!;
  expect(element.kind).toBe("resistor");
  const drawing = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot())).children.find(e => e.name === "g")!;
  const caption = drawing.children.find(e => e.attributes.some(a => a.name === "data-element" && a.value === String(index)))!.children.find(e => e.name === "text")!;
  const x = Number(caption.attributes.find(a => a.name === "x")!.value), y = Number(caption.attributes.find(a => a.name === "y")!.value);
  const own = Math.hypot(x - (element.start[0] + element.end[0]) / 2, y - (element.start[1] + element.end[1]) / 2);
  for (const other of circuit.elements.filter(e => e !== element && e.kind === "resistor"))
    expect(own).toBeLessThan(Math.hypot(x - (other.start[0] + other.end[0]) / 2, y - (other.start[1] + other.end[1]) / 2));
});
