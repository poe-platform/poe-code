import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import source from "./caption-triode.json" with { type: "json" };

test.each([0, 90, 180, 270])("public triode amplifier captions clear the tube envelope (%i°)", angle => {
  const original = parseCircuit(source), state = new CircuitSimulation(original).step();
  const radians = angle * Math.PI / 180;
  const rotate = ([x, y]: readonly number[]): readonly [number, number] => [Math.round(x! * Math.cos(radians) - y! * Math.sin(radians)), Math.round(x! * Math.sin(radians) + y! * Math.cos(radians))];
  const circuit = angle ? { ...original, elements: original.elements.map(e => ({ ...e, start: rotate(e.start), end: rotate(e.end) })) } : original;
  const tube = circuit.elements.find(e => e.kind === "triode")!;
  const drawing = parseXml(renderCircuit(circuit, state)).children.find(e => e.name === "g")!;
  const captions = drawing.children.filter(g => g.attributes.some(a => a.name === "data-kind" && ["resistor", "capacitor"].includes(a.value)))
    .flatMap(g => g.children.filter(e => e.name === "text"));
  expect(captions.length).toBe(7);
  for (const caption of captions) {
    const x = Number(caption.attributes.find(a => a.name === "x")!.value), y = Number(caption.attributes.find(a => a.name === "y")!.value);
    const size = Number(caption.attributes.find(a => a.name === "font-size")!.value), halfWidth = caption.text.length * size * .29;
    const nearestX = Math.max(x - halfWidth, Math.min(tube.end[0], x + halfWidth));
    const nearestY = Math.max(y - size, Math.min(tube.end[1], y + size / 4));
    // The tube envelope has a 24-unit radius and a 2-unit stroke. Keep text
    // outside the stroke with a readable gap, including rotated arrangements.
    expect(Math.hypot(nearestX - tube.end[0], nearestY - tube.end[1]), caption.text).toBeGreaterThanOrEqual(27);
  }
});
