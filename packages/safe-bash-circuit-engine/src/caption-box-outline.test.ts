import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import source from "./caption-association.json" with { type: "json" };

test.each([0, 90, 180, 270])("internal 555 resistor captions clear the annotation box outline (%i°)", angle => {
  const original = parseCircuit(source), radians = angle * Math.PI / 180;
  const rotate = ([x, y]: readonly number[]): readonly [number, number] => [Math.round(x! * Math.cos(radians) - y! * Math.sin(radians)), Math.round(x! * Math.sin(radians) + y! * Math.cos(radians))];
  const circuit = { ...original, elements: original.elements.map(e => ({ ...e, start: rotate(e.start), end: rotate(e.end) })) };
  const drawing = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot())).children.find(e => e.name === "g")!;
  const caption = drawing.children.find(e => e.attributes.some(a => a.name === "data-element" && a.value === "2"))!.children.find(e => e.name === "text")!;
  const x = Number(caption.attributes.find(a => a.name === "x")!.value), y = Number(caption.attributes.find(a => a.name === "y")!.value);
  const size = Number(caption.attributes.find(a => a.name === "font-size")!.value), halfWidth = caption.text.length * size * .29;
  const box = circuit.elements.find(e => e.kind === "box")!;
  const [left, right] = [box.start[0], box.end[0]].sort((a, b) => a - b), [top, bottom] = [box.start[1], box.end[1]].sort((a, b) => a - b);
  const textLeft = x - halfWidth - 1, textRight = x + halfWidth + 1, textTop = y - size - 1, textBottom = y + size / 4 + 1;
  // Reserve the outline, not the empty space inside this annotated region.
  for (const px of [left!, right!])
    expect(px < textLeft || px > textRight || bottom! < textTop || top! > textBottom).toBe(true);
  for (const py of [top!, bottom!])
    expect(py < textTop || py > textBottom || right! < textLeft || left! > textRight).toBe(true);
});
