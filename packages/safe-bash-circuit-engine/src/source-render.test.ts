import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

test.each(["v", "R"])("%s voltage sources show their waveform and frequency", type => {
  const shapes = new Set<string>();
  for (let waveform = 1; waveform <= 5; waveform++) {
    const circuit = parseCircuit(`${type} 0 0 80 0 0 ${waveform} 60 5 0 0 .5\nr 80 0 0 0 0 1000`);
    const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
    expect(svg).toContain(">60 Hz</text>");
    const source = svg.slice(svg.indexOf('data-element="0"'), svg.indexOf('data-element="1"'));
    const glyph = source.slice(source.indexOf('<circle'), source.indexOf('</g>'));
    shapes.add(glyph);
    expect(glyph).toContain('<path');
  }
  expect(shapes.size).toBe(5);
});

test("DC sources retain their voltage label", () => {
  const circuit = parseCircuit("v 0 0 80 0 0 0 60 5 0\nr 80 0 0 0 0 1000");
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
  expect(svg).toContain(">5 V</text>");
  expect(svg).not.toContain("Hz</text>");
});
