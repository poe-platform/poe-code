import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import sources from "./caption-crystal.json" with { type: "json" };

for (const [name, source] of Object.entries(sources)) test.each([0, 90, 180, 270])(`${name} crystal frequency clears its body and plates (%i°)`, angle => {
  const original = parseCircuit(source), state = new CircuitSimulation(original).snapshot();
  const radians = angle * Math.PI / 180;
  const rotate = ([x, y]: readonly number[]): readonly [number, number] => [Math.round(x! * Math.cos(radians) - y! * Math.sin(radians)), Math.round(x! * Math.sin(radians) + y! * Math.cos(radians))];
  const circuit = { ...original, elements: original.elements.map(e => ({ ...e, start: rotate(e.start), end: rotate(e.end) })) };
  const crystal = circuit.elements.find(e => e.kind === "crystal")!;
  const drawing = parseXml(renderCircuit(circuit, state)).children.find(e => e.name === "g")!;
  const caption = drawing.children.find(e => e.attributes.some(a => a.name === "data-kind" && a.value === "crystal"))!.children.find(e => e.name === "text")!;
  expect(caption.text).toContain("Hz");
  const x = Number(caption.attributes.find(a => a.name === "x")!.value), y = Number(caption.attributes.find(a => a.name === "y")!.value);
  const size = Number(caption.attributes.find(a => a.name === "font-size")!.value), halfWidth = caption.text.length * size * .29;
  const mx = (crystal.start[0] + crystal.end[0]) / 2, my = (crystal.start[1] + crystal.end[1]) / 2;
  const vertical = crystal.start[0] === crystal.end[0];
  // Allow the caption's width beside a vertical crystal, but keep its nearest
  // edge within 20 units of the symbol rather than beyond the distant lead.
  const gapX = Math.max(Math.abs(x - mx) - halfWidth - (vertical ? 16 : 12), 0);
  const halfHeight = vertical ? 12 : 16;
  const gapY = Math.max(y - size - my - halfHeight, my - halfHeight - y - size / 4, 0);
  expect(Math.hypot(gapX, gapY), "frequency stays beside its crystal").toBeLessThanOrEqual(20);
  for (let i = 0; i <= 100; i++) {
    const px = crystal.start[0] + (crystal.end[0] - crystal.start[0]) * i / 100;
    const py = crystal.start[1] + (crystal.end[1] - crystal.start[1]) * i / 100;
    expect(px < x - halfWidth - 1 || px > x + halfWidth + 1 || py < y - size - 1 || py > y + size / 4 + 1,
      "frequency clears the crystal leads").toBe(true);
  }
  // Body is 14 by 32; the two plates sit 12 units either side of its center.
  for (const [cx, cy, width, height] of [[0, 0, 7, 16], [-12, 0, 1, 14], [12, 0, 1, 14]]) {
    const px = mx + (vertical ? cy! : cx!), py = my + (vertical ? cx! : cy!);
    const hw = vertical ? height! : width!, hh = vertical ? width! : height!;
    expect(x + halfWidth < px - hw - 1 || x - halfWidth > px + hw + 1
      || y + size / 4 < py - hh - 1 || y - size > py + hh + 1, caption.text).toBe(true);
  }
});
