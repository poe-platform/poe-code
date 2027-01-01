import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import source from "./timer-compact-label.json" with { type: "json" };

// Rounded-up glyph widths measured in the browser with the SVG font stack.
const widths: Record<string, number> = { "555": 1.9, DIS: 1.74, TRIG: 2.44, THR: 2.14, VCC: 2.19, CTL: 2, OUT: 2.25, RST: 2.03, GND: 2.32 };

test.each([5, 1, 3, 0, 2, 4])("public 555 sequencer pin names and titles remain separate (flags %i)", flags => {
  const original = parseCircuit(source);
  const circuit = { ...original, elements: original.elements.map(e => e.kind === "timer" ? { ...e, flags } : e) };
  const drawing = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot())).children.find(e => e.name === "g")!;
  let count = 0;
  for (const [index, element] of circuit.elements.entries()) {
    if (element.kind !== "timer") continue;
    count++;
    const group = drawing.children.find(e => e.attributes.some(a => a.name === "data-element" && a.value === String(index)))!;
    const captions = group.children.filter(e => e.name === "text").map(label => {
      const attr = (key: string) => label.attributes.find(a => a.name === key)!.value;
      const x = Number(attr("x")), y = Number(attr("y")), size = Number(attr("font-size")), width = widths[label.text]! * size;
      const left = x - (attr("text-anchor") === "middle" ? width / 2 : attr("text-anchor") === "end" ? width : 0);
      return { left, right: left + width, top: y - size, bottom: y + size / 4, text: label.text };
    });
    expect(captions.map(c => c.text)).toEqual(["555", "DIS", "TRIG", "THR", "VCC", "CTL", "OUT", ...(flags & 6 ? ["RST"] : []), ...(flags & 4 ? ["GND"] : [])]);
    const spacing = flags & 1 ? 16 : 32;
    for (const caption of captions) {
      expect(caption.left).toBeGreaterThan(element.start[0] + spacing / 2);
      expect(caption.right).toBeLessThan(element.start[0] + spacing * 3.5);
      expect(caption.top).toBeGreaterThan(element.start[1] - spacing / 2);
      expect(caption.bottom).toBeLessThan(element.start[1] + spacing * 4.5);
    }
    for (const [i, a] of captions.entries()) for (const b of captions.slice(i + 1))
      expect(a.right + 2 <= b.left || a.left - 2 >= b.right || a.bottom + 2 <= b.top || a.top - 2 >= b.bottom, `${a.text} needs clearance from ${b.text}`).toBe(true);
  }
  expect(count).toBe(3);
});
