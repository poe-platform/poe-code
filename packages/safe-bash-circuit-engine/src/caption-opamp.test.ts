import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import source from "./caption-opamp.json" with { type: "json" };

for (const kind of ["opamp", "comparator", "norton"] as const)
test.each([0, 90, 180, 270])(`public chaotic oscillator captions clear ${kind} outlines after %i° rotation`, angle => {
  const original = parseCircuit(source);
  const radians = angle * Math.PI / 180;
  const rotate = ([x, y]: readonly number[]): readonly [number, number] => [Math.round(x! * Math.cos(radians) - y! * Math.sin(radians)), Math.round(x! * Math.sin(radians) + y! * Math.cos(radians))];
  const circuit = angle ? { ...original, elements: original.elements.map(e => ({ ...e, start: rotate(e.start), end: rotate(e.end) })) } : original;
  const state = new CircuitSimulation(circuit).snapshot();
  // The unmodified example uses op-amps. Separate drawing controls cover the
  // other amplifier symbols without assigning them the op-amp's electrical model.
  const drawingCircuit = kind === "opamp" ? circuit : { ...circuit, elements: circuit.elements.map(e => e.kind === "opamp" ? { ...e, kind } : e) };
  const drawing = parseXml(renderCircuit(drawingCircuit, state)).children.find(e => e.name === "g")!;
  const captions = drawing.children.filter(g => g.attributes.some(a => a.name === "data-kind" && a.value === "capacitor"))
    .flatMap(g => g.children.filter(e => e.name === "text")).map(e => {
      const x = Number(e.attributes.find(a => a.name === "x")!.value), y = Number(e.attributes.find(a => a.name === "y")!.value);
      const size = Number(e.attributes.find(a => a.name === "font-size")!.value), halfWidth = e.text.length * size * .29;
      return { left: x - halfWidth, right: x + halfWidth, top: y - size * .8, bottom: y + size / 4, text: e.text };
    });
  for (const amplifier of circuit.elements.filter(e => e.kind === "opamp")) {
    const dx = amplifier.end[0] - amplifier.start[0], dy = amplifier.end[1] - amplifier.start[1], length = Math.hypot(dx, dy);
    const center = length / 2, halfWidth = Math.min(18, center), halfHeight = amplifier.flags & 2 ? 16 : 32;
    const corners = [[center - halfWidth, -halfHeight], [center + halfWidth, 0], [center - halfWidth, halfHeight]];
    for (let edge = 0; edge < 3; edge++) {
      const a = corners[edge]!, b = corners[(edge + 1) % 3]!;
      for (let i = 0; i <= 100; i++) {
        const along = a[0]! + (b[0]! - a[0]!) * i / 100, across = a[1]! + (b[1]! - a[1]!) * i / 100;
        const x = amplifier.start[0] + (along * dx - across * dy) / length;
        const y = amplifier.start[1] + (along * dy + across * dx) / length;
        for (const caption of captions) expect(x < caption.left - 1 || x > caption.right + 1 || y < caption.top - 1 || y > caption.bottom + 1,
          `${caption.text} covers amplifier at ${amplifier.start}`).toBe(true);
      }
    }
  }
});
