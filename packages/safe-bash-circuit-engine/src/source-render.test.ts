import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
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


test.each([["R", -32, -32], ["R", 32, 32], ["R", -32, 32], ["R", 32, -32], ["v", 64, 0], ["i", 64, 0]] as const)("%s source at offset %s,%s keeps its label outside its circular symbol", (type, dx, dy) => {
  const circuit = parseCircuit(`${type} 240 240 ${240 + dx} ${240 + dy} 0 ${type === "i" ? ".01" : "2 1 5 0"}\nr 240 240 ${240 + dx} ${240 + dy} 0 1000`);
  const svg = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step()));
  const component = svg.children.flatMap(node => node.children).find(node => node.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
  const label = component.children.find(node => node.name === "text")!;
  const x = Number(label.attributes.find(a => a.name === "x")!.value), y = Number(label.attributes.find(a => a.name === "y")!.value);
  const cx = 240 + dx * (type === "R" ? 1 : .5), cy = 240 + dy * (type === "R" ? 1 : .5);
  const halfWidth = Array.from(label.text).length * 3.5 + 3;
  const nearestX = Math.max(x - halfWidth, Math.min(x + halfWidth, cx));
  const nearestY = Math.max(y - 12, Math.min(y + 3, cy));
  expect(Math.hypot(cx - nearestX, cy - nearestY)).toBeGreaterThanOrEqual(20);
});

// Live canvas/API controls show the configured DC voltage, including bias,
// before the first solve and after it. Captions are not terminal measurements.
test.each(["R", "v"].flatMap(type => [-5, 0, 5].flatMap(value => [0, 2].map(offset => ({ type, value, offset }))))) (
  "$type DC caption retains $value V plus $offset V before simulation", ({ type, value, offset }) => {
    const source = type === "R"
      ? `<cir><R x="160 96 128 96" wf="0" maxv="${value}" bias="${offset}"/><r x="160 96 256 96" r="1000"/><g x="256 96 256 128"/></cir>`
      : `<cir><v x="160 192 160 96" wf="0" maxv="${value}" bias="${offset}"/><r x="160 96 256 96" r="1000"/><w x="256 96 256 192"/><w x="256 192 160 192"/><g x="160 192 160 224"/></cir>`;
    const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
    for (const state of [simulation.snapshot(), simulation.step()])
      expect(renderCircuit(circuit, state)).toContain(`>${value + offset} V</text>`);
  }
);

test("zero DC caption ignores terminal roundoff in amplifier feedback", () => {
  const circuit = parseCircuit('<cir ts="1e-6"><a x="100 100 200 100" vd="0" ga="100000" ma="5" mi="0"/><R x="100 84 68 84" maxv="0"/><r x="100 116 200 100" r="1000"/><r x="100 116 100 160" r="1000"/><g x="100 160 100 192"/></cir>');
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[1]!.voltage).not.toBe(0);
  expect(renderCircuit(circuit, state)).toContain('>0 V</text>');
  expect(renderCircuit(circuit, state)).not.toContain('e-21 V</text>');
});

test("an explicitly tiny DC supply remains visible", () => {
  const circuit = parseCircuit('<cir><R x="0 0 -32 0" maxv="1e-15"/><r x="0 0 0 80" r="1000"/><g x="0 80 0 112"/></cir>');
  const simulation = new CircuitSimulation(circuit);
  for (const state of [simulation.snapshot(), simulation.step()])
    expect(renderCircuit(circuit, state)).toContain('>1.00e-15 V</text>');
});
