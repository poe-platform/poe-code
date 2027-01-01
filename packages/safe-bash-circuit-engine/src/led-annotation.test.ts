import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import source from "./led-annotation.json" with { type: "json" };

test.each([0, 513])("public soft power switch emission arrows clear the load annotation after %i steps", steps => {
  const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
  for (let step = 0; step < steps; step++) simulation.step();
  const drawing = parseXml(renderCircuit(circuit, simulation.snapshot())).children.find(e => e.name === "g")!;
  const led = drawing.children.find(e => e.attributes.some(a => a.name === "data-kind" && a.value === "led"))!;
  const symbol = led.children.find(e => e.name === "g")!;
  const arrows = symbol.children.filter(e => e.name === "path").at(-1)!;
  const path = arrows.attributes.find(a => a.name === "d")!.value;
  const element = circuit.elements[Number(led.attributes.find(a => a.name === "data-element")!.value)]!;
  const annotation = circuit.elements.find(e => e.kind === "text" && e.label === "load")!;
  const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1], length = Math.hypot(dx, dy);
  // Each emission shaft starts with a move followed by its outward relative line.
  const shafts = [...path.matchAll(/M([-\d.]+) ([-\d.]+)l([-\d.]+) ([-\d.]+)/g)];
  expect(shafts).toHaveLength(2);
  for (const shaft of shafts) {
    const along = Number(shaft[1]) + Number(shaft[3]), across = Number(shaft[2]) + Number(shaft[4]);
    const x = element.start[0] + (along * dx - across * dy) / length;
    const y = element.start[1] + (along * dy + across * dx) / length;
    const font = annotation.params[0]!;
    // Two pixels of empty space in addition to the one-pixel stroke radius.
    expect(x + 3 <= annotation.start[0] || y + 3 <= annotation.start[1] - font || y - 3 >= annotation.start[1] + font * .3,
      "emission arrow touches the fixed load annotation").toBe(true);
  }
});
