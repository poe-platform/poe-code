import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import source from "./caption-switch.json" with { type: "json" };

for (const mirrored of [false, true])
test.each([0, 90, 180, 270])(`DRAM reference caption clears open switch arms (mirrored=${mirrored}, rotation=%i°)`, angle => {
  const original = parseCircuit(source), state = new CircuitSimulation(original).step();
  const radians = angle * Math.PI / 180;
  const rotate = ([x, y]: readonly number[]): readonly [number, number] => [Math.round(x! * Math.cos(radians) - y! * Math.sin(radians)), Math.round(x! * Math.sin(radians) + y! * Math.cos(radians))];
  // Preserve the real source/state; rotations and mirrored arm travel are
  // separate drawing controls, not modified public fixtures.
  const circuit = !mirrored && angle === 0 ? original : { ...original, elements: original.elements.map(e => ({ ...e, start: rotate(e.start), end: rotate(e.end), flags: mirrored && e.kind === "analog-switch" ? e.flags ^ 4 : e.flags })) };
  const index = circuit.elements.findIndex(e => e.kind === "rail" && e.params[2] === 2.5);
  const drawing = parseXml(renderCircuit(circuit, state)).children.find(e => e.name === "g")!;
  const caption = drawing.children.find(e => e.attributes.some(a => a.name === "data-element" && a.value === String(index)))!.children.find(e => e.name === "text")!;
  expect(caption.text).toBe("2.5 V");
  const x = Number(caption.attributes.find(a => a.name === "x")!.value), y = Number(caption.attributes.find(a => a.name === "y")!.value);
  const size = Number(caption.attributes.find(a => a.name === "font-size")!.value), halfWidth = caption.text.length * size * .29;
  for (const element of circuit.elements.filter(e => e.kind === "analog-switch")) {
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy), half = Math.min(18, length / 2);
    for (let i = 0; i <= 100; i++) {
      const along = length / 2 - half + 2 * half * i / 100, across = (element.flags & 4 ? 12 : -12) * i / 100;
      const px = element.start[0] + (along * dx - across * dy) / length, py = element.start[1] + (along * dy + across * dx) / length;
      expect(px < x - halfWidth - 1 || px > x + halfWidth + 1 || py < y - size * .8 - 1 || py > y + size / 4 + 1,
        `reference value covers switch at ${element.start}`).toBe(true);
    }
  }
  for (const wire of [...circuit.elements.filter(e => e.type === "w"), circuit.elements[index]!]) {
    for (let i = 0; i <= 100; i++) {
      const px = wire.start[0] + (wire.end[0] - wire.start[0]) * i / 100;
      const py = wire.start[1] + (wire.end[1] - wire.start[1]) * i / 100;
      expect(px < x - halfWidth - 1 || px > x + halfWidth + 1 || py < y - size * .8 - 1 || py > y + size / 4 + 1,
        `reference value covers wire at ${wire.start}`).toBe(true);
    }
  }
});
