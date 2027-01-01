import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import source from "./caption-source-association.json" with { type: "json" };

test.each([0, 90, 180, 270])("multiplier carry-in supply value stays beside its own terminal (%i°)", angle => {
  const original = parseCircuit(source), state = new CircuitSimulation(original).step();
  const radians = angle * Math.PI / 180;
  const rotate = ([x, y]: readonly number[]): readonly [number, number] => [Math.round(x! * Math.cos(radians) - y! * Math.sin(radians)), Math.round(x! * Math.sin(radians) + y! * Math.cos(radians))];
  const circuit = angle ? { ...original, elements: original.elements.map(e => ({ ...e, start: rotate(e.start), end: rotate(e.end), params: e.type === "rw" ? e.params.flatMap((_, i) => i % 2 ? [] : rotate(e.params.slice(i, i + 2))) : e.params })) } : original;
  const index = 275, rail = circuit.elements[index]!;
  expect(rail.kind).toBe("rail");
  const drawing = parseXml(renderCircuit(circuit, state)).children.find(e => e.name === "g")!;
  const caption = drawing.children.find(e => e.attributes.some(a => a.name === "data-element" && a.value === String(index)))!.children.find(e => e.name === "text")!;
  expect(caption.text).toBe("5 V");
  const x = Number(caption.attributes.find(a => a.name === "x")!.value), y = Number(caption.attributes.find(a => a.name === "y")!.value);
  // The unchanged public fixture feeds Cin. A and B are separate neighboring inputs.
  const center = rotate([1744, 2176]);
  for (const pin of [[1760, 2112], [1760, 2144]]) {
    const neighbor = rotate(pin);
    expect(Math.hypot(x - center[0], y - center[1])).toBeLessThan(Math.hypot(x - neighbor[0], y - neighbor[1]));
  }
});
