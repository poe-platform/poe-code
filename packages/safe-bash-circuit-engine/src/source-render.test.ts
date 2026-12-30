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

test.each(["R 0 0 0 -40 0 0 40 5 0", "172 0 0 0 -40 0 7 3.5 5 0 0 .5 Voltage"])("hidden component values preserve DC supply labels: %s", source => {
  const circuit = parseCircuit(`$ 17 .000005 1 50 5\n${source}\nr 0 0 0 80 0 1000\ng 0 80 0 100 0`);
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
  expect(svg).toContain(source.startsWith("172") ? ">3.5 V</text>" : ">5 V</text>");
  expect(svg).not.toContain(">1 kΩ</text>");
});

test.each(["R", "v"])("hidden values still hide %s AC frequency labels", type => {
  const circuit = parseCircuit(`$ 17 .000005 1 50 5\n${type} 0 0 0 -40 0 1 60 5 0\nr 0 0 0 -40 0 1000`);
  expect(renderCircuit(circuit, new CircuitSimulation(circuit).step())).not.toContain(">60 Hz</text>");
});
