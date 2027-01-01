import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import source from "./caption-inductor.json" with { type: "json" };

test.each([0, 90, 180, 270])("public Bessel/Butterworth captions clear inductor coils (%i°)", angle => {
  const original = parseCircuit(source), state = new CircuitSimulation(original).snapshot();
  const radians = angle * Math.PI / 180;
  const rotate = ([x, y]: readonly number[]): readonly [number, number] => [Math.round(x! * Math.cos(radians) - y! * Math.sin(radians)), Math.round(x! * Math.sin(radians) + y! * Math.cos(radians))];
  const circuit = { ...original, elements: original.elements.map(e => ({ ...e, start: rotate(e.start), end: rotate(e.end) })) };
  const drawing = parseXml(renderCircuit(circuit, state)).children.find(e => e.name === "g")!;
  for (const group of drawing.children) for (const caption of group.children.filter(e => e.name === "text")) {
    const x = Number(caption.attributes.find(a => a.name === "x")!.value), y = Number(caption.attributes.find(a => a.name === "y")!.value);
    const size = Number(caption.attributes.find(a => a.name === "font-size")!.value);
    const halfWidth = caption.text.length * size * .29;
    for (const coil of circuit.elements.filter(e => e.kind === "inductor")) {
      const dx = coil.end[0] - coil.start[0], dy = coil.end[1] - coil.start[1], length = Math.hypot(dx, dy);
      const mx = (coil.start[0] + coil.end[0]) / 2, my = (coil.start[1] + coil.end[1]) / 2;
      // Each of the four turns is a half ellipse, 9 units wide and 8 high.
      // Check its visible stroke, not the straight line between the terminals.
      for (let turn = 0; turn < 4; turn++) for (let sample = 0; sample <= 16; sample++) {
        const theta = Math.PI * sample / 16;
        const along = -18 + turn * 9 + 4.5 - 4.5 * Math.cos(theta), across = -8 * Math.sin(theta);
        const px = mx + (along * dx - across * dy) / length, py = my + (along * dy + across * dx) / length;
        expect(px < x - halfWidth - 1 || px > x + halfWidth + 1 || py < y - size * .8 - 1 || py > y + size / 4 + 1,
          `${caption.text} covers coil at ${mx},${my}`).toBe(true);
      }
    }
  }
});
