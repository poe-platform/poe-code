import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import sources from "./caption-memristor.json" with { type: "json" };

for (const steps of [0, 513]) test.each([0, 90, 180, 270])(`public crossbar values stay beside their own memristors after ${steps} steps (%i°)`, angle => {
  const original = parseCircuit(sources["mr-crossbar"]), simulation = new CircuitSimulation(original);
  for (let step = 0; step < steps; step++) simulation.step();
  const radians = angle * Math.PI / 180;
  const rotate = ([x, y]: readonly number[]): readonly [number, number] => [Math.round(x! * Math.cos(radians) - y! * Math.sin(radians)), Math.round(x! * Math.sin(radians) + y! * Math.cos(radians))];
  const circuit = { ...original, elements: original.elements.map(e => ({ ...e, start: rotate(e.start), end: rotate(e.end) })) };
  const drawing = parseXml(renderCircuit(circuit, simulation.snapshot())).children.find(e => e.name === "g")!;
  const groups = drawing.children.filter(g => g.attributes.some(a => a.name === "data-kind" && a.value === "memristor"));
  expect(groups).toHaveLength(8);
  for (const group of groups) {
    const index = Number(group.attributes.find(a => a.name === "data-element")!.value), element = circuit.elements[index]!;
    const caption = group.children.find(e => e.name === "text")!;
    const x = Number(caption.attributes.find(a => a.name === "x")!.value), y = Number(caption.attributes.find(a => a.name === "y")!.value);
    const size = Number(caption.attributes.find(a => a.name === "font-size")!.value), halfWidth = caption.text.length * size * .29;
    const textCorners = [[x - halfWidth, y - size], [x + halfWidth, y - size], [x + halfWidth, y + size / 4], [x - halfWidth, y + size / 4]];
    const own = Math.hypot(x - (element.start[0] + element.end[0]) / 2, y - (element.start[1] + element.end[1]) / 2);
    for (const other of circuit.elements.filter(e => e !== element && (e.kind === "memristor" || e.kind === "resistor"))) {
      const distance = Math.hypot(x - (other.start[0] + other.end[0]) / 2, y - (other.start[1] + other.end[1]) / 2);
      expect(own, `element ${index}: ${caption.text} must name its own device`).toBeLessThanOrEqual(distance);
    }
    for (const other of circuit.elements.filter(e => e.kind === "memristor")) {
      const dx = other.end[0] - other.start[0], dy = other.end[1] - other.start[1], length = Math.hypot(dx, dy);
      const mx = (other.start[0] + other.end[0]) / 2, my = (other.start[1] + other.end[1]) / 2, half = Math.min(18, length / 2);
      const bodyCorners = [[-half, -10], [half, -10], [half, 10], [-half, 10]].map(([along, across]) =>
        [mx + (along! * dx - across! * dy) / length, my + (along! * dy + across! * dx) / length]);
      // Separating axes check the rotated symbol itself, not a generous upright box.
      const clear = [[1, 0], [0, 1], [dx / length, dy / length], [-dy / length, dx / length]].some(([ax, ay]) => {
        const a = textCorners.map(([px, py]) => px! * ax! + py! * ay!), b = bodyCorners.map(([px, py]) => px! * ax! + py! * ay!);
        return Math.max(...a) + 1 < Math.min(...b) || Math.max(...b) + 1 < Math.min(...a);
      });
      expect(clear, `element ${index}: ${caption.text} crosses a memristor body`).toBe(true);
    }
  }
});

for (const [name, source] of Object.entries(sources))
for (const steps of [0, 513]) test.each([0, 90, 180, 270])(`${name} captions clear their leads after ${steps} steps (%i°)`, angle => {
  const original = parseCircuit(source), simulation = new CircuitSimulation(original);
  for (let step = 0; step < steps; step++) simulation.step();
  const radians = angle * Math.PI / 180;
  const rotate = ([x, y]: readonly number[]): readonly [number, number] => [Math.round(x! * Math.cos(radians) - y! * Math.sin(radians)), Math.round(x! * Math.sin(radians) + y! * Math.cos(radians))];
  const circuit = { ...original, elements: original.elements.map(e => ({ ...e, start: rotate(e.start), end: rotate(e.end) })) };
  const drawing = parseXml(renderCircuit(circuit, simulation.snapshot())).children.find(e => e.name === "g")!;
  for (const group of drawing.children.filter(g => g.attributes.some(a => a.name === "data-kind" && a.value === "memristor"))) {
    const index = Number(group.attributes.find(a => a.name === "data-element")!.value), element = circuit.elements[index]!;
    const caption = group.children.find(e => e.name === "text")!;
    const x = Number(caption.attributes.find(a => a.name === "x")!.value), y = Number(caption.attributes.find(a => a.name === "y")!.value);
    const size = Number(caption.attributes.find(a => a.name === "font-size")!.value), halfWidth = caption.text.length * size * .29;
    for (let i = 0; i <= 100; i++) {
      const px = element.start[0] + (element.end[0] - element.start[0]) * i / 100;
      const py = element.start[1] + (element.end[1] - element.start[1]) * i / 100;
      expect(px < x - halfWidth - 1 || px > x + halfWidth + 1 || py < y - size - 1 || py > y + size / 4 + 1,
        `${caption.text} crosses its lead`).toBe(true);
    }
  }
});
