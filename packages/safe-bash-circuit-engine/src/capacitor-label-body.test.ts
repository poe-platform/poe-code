import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import fixtures from "./isolated-linear-rail.json" with { type: "json" };
import phaseSequence from "./capacitor-label-phase.json" with { type: "json" };

test.each([
  ["public RMS converter", fixtures.rmsconverter.source, false],
  ["polarized RMS control", fixtures.rmsconverter.source, true],
  ["public phase sequencer", phaseSequence, false]
] as const)("%s capacitor values clear their plates and leads", (ignoredName, source, polarized) => {
  const original = parseCircuit(source);
  // Public files remain unchanged; the separate polarized control covers the
  // curved plate used by the public buck and boost converter examples.
  const circuit = polarized ? { ...original, elements: original.elements.map(e => e.kind === "capacitor" ? { ...e, type: "pc" } : e) } : original;
  const svg = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot()));
  const drawing = svg.children.find(e => e.name === "g")!;
  for (const [index, element] of circuit.elements.entries()) {
    if (element.kind !== "capacitor") continue;
    const group = drawing.children.find(e => e.attributes.some(a => a.name === "data-element" && a.value === String(index)))!;
    const label = group.children.find(e => e.name === "text")!;
    const x = Number(label.attributes.find(a => a.name === "x")!.value);
    const y = Number(label.attributes.find(a => a.name === "y")!.value);
    const size = Number(label.attributes.find(a => a.name === "font-size")!.value);
    const halfWidth = Array.from(label.text).length * size * 7 / 24 + (size < 12 ? 1 : 3);
    const mx = (element.start[0] + element.end[0]) / 2, my = (element.start[1] + element.end[1]) / 2;
    const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1];
    const length = Math.hypot(dx, dy);
    for (let along = 0; along <= length; along++) {
      const px = element.start[0] + along * dx / length, py = element.start[1] + along * dy / length;
      expect(px < x - halfWidth - 1 || px > x + halfWidth + 1 || py < y - size * .8 - 1 || py > y + size / 4 + 1,
        `element ${index}: ${label.text} covers its lead`).toBe(true);
    }
    for (const plate of [-4, 4]) for (let height = -13; height <= 13; height++) {
      // Sample both straight plates, or the curved plate's quadratic outline.
      const along = polarized && plate > 0 ? 4 + 4 * (height / 13) ** 2 : plate;
      const px = mx + (along * dx - height * dy) / length;
      const py = my + (along * dy + height * dx) / length;
      expect(px < x - halfWidth - 1 || px > x + halfWidth + 1 || py < y - size * .8 - 1 || py > y + size / 4 + 1,
        `element ${index}: ${label.text}`).toBe(true);
    }
  }
});

test("public phase sequencer captions clear neighboring capacitor plates and leads", () => {
  const circuit = parseCircuit(phaseSequence);
  const drawing = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot())).children.find(e => e.name === "g")!;
  for (const group of drawing.children) {
    const index = Number(group.attributes.find(a => a.name === "data-element")?.value);
    if (!["capacitor", "resistor"].includes(circuit.elements[index]?.kind ?? "")) continue;
    for (const label of group.children.filter(e => e.name === "text")) {
      const x = Number(label.attributes.find(a => a.name === "x")!.value);
      const y = Number(label.attributes.find(a => a.name === "y")!.value);
      const size = Number(label.attributes.find(a => a.name === "font-size")!.value);
      const halfWidth = Array.from(label.text).length * size * 7 / 24 + (size < 12 ? 1 : 3);
      for (const capacitor of circuit.elements.filter(e => e.kind === "capacitor")) {
        const dx = capacitor.end[0] - capacitor.start[0], dy = capacitor.end[1] - capacitor.start[1], length = Math.hypot(dx, dy);
        const mx = (capacitor.start[0] + capacitor.end[0]) / 2, my = (capacitor.start[1] + capacitor.end[1]) / 2;
        for (let along = 0; along <= length; along++) {
          const px = capacitor.start[0] + along * dx / length, py = capacitor.start[1] + along * dy / length;
          expect(px < x - halfWidth - 1 || px > x + halfWidth + 1 || py < y - size * .8 - 1 || py > y + size / 4 + 1,
            `element ${index}: ${label.text} covers a capacitor lead at ${mx},${my}`).toBe(true);
        }
        for (const plate of [-4, 4]) for (let height = -13; height <= 13; height++) {
          const px = mx + (plate * dx - height * dy) / length, py = my + (plate * dy + height * dx) / length;
          expect(px < x - halfWidth - 1 || px > x + halfWidth + 1 || py < y - size * .8 - 1 || py > y + size / 4 + 1,
            `element ${index}: ${label.text} covers a capacitor at ${mx},${my}`).toBe(true);
        }
      }
      if (circuit.elements[index]!.kind === "capacitor") {
        const e = circuit.elements[index]!;
        expect(Math.abs(x - (e.start[0] + e.end[0]) / 2), `element ${index} x`).toBeLessThanOrEqual(48);
        expect(Math.abs(y - (e.start[1] + e.end[1]) / 2), `element ${index} y`).toBeLessThanOrEqual(48);
      }
    }
  }
});

test("RMS output capacitor caption stays aligned with its own feedback branch", () => {
  const circuit = parseCircuit(fixtures.rmsconverter.source);
  const index = circuit.elements.findIndex(e => e.kind === "capacitor" && e.params[0] === 1e-6);
  const group = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot())).children.find(e => e.name === "g")!.children
    .find(e => e.attributes.some(a => a.name === "data-element" && a.value === String(index)))!;
  const label = group.children.find(e => e.name === "text")!;
  const x = Number(label.attributes.find(a => a.name === "x")!.value);
  expect(Math.abs(x - 512)).toBeLessThanOrEqual(48);
});

test("public phase sequencer component captions remain distinct", () => {
  const circuit = parseCircuit(phaseSequence);
  const drawing = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot())).children.find(e => e.name === "g")!;
  const captions = drawing.children.flatMap(g => g.children.filter(e => e.name === "text")).map(label => {
    const x = Number(label.attributes.find(a => a.name === "x")!.value);
    const y = Number(label.attributes.find(a => a.name === "y")!.value);
    const size = Number(label.attributes.find(a => a.name === "font-size")!.value);
    const halfWidth = Array.from(label.text).length * size * .3;
    return { left: x - halfWidth, right: x + halfWidth, top: y - size * .8, bottom: y + size / 4, text: label.text };
  });
  for (const resistor of circuit.elements.filter(e => e.kind === "resistor")) {
    const mx = (resistor.start[0] + resistor.end[0]) / 2, my = resistor.start[1];
    for (const caption of captions) expect(caption.right <= mx - 20 || caption.left >= mx + 20 || caption.bottom <= my - 8 || caption.top >= my + 8,
      `${caption.text} overlaps the resistor at ${mx},${my}`).toBe(true);
  }
  for (const [i, a] of captions.entries()) for (const b of captions.slice(i + 1))
    expect(a.left >= b.right || a.right <= b.left || a.top >= b.bottom || a.bottom <= b.top, `${a.text} overlaps ${b.text}`).toBe(true);
});
