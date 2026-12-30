import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Public 555int uses a box with reversed corners. Neither corner is a terminal.
test.each([
  'b 320 256 160 96 0\nr 160 96 224 96 0 1000\nR 160 96 128 96 0 0 40 5\ng 224 96 224 128 0',
  '<cir><b x="320 256 160 96"/><r x="160 96 224 96" r="1000"/><R x="160 96 128 96" maxv="5"/><g x="224 96 224 128"/></cir>'
])("box annotations preserve reversed bounds without connecting corners", source => {
  const circuit = parseCircuit(source), box = circuit.elements[0]!;
  expect(box.kind).toBe("box");
  expect(elementPins(box)).toEqual([]);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]).toMatchObject({ voltage: 0, current: 0, voltages: [], currents: [] });
  expect(state.elements[1]!.current).toBeCloseTo(.005, 12);
  const svg = parseXml(renderCircuit(circuit, state));
  const annotation = svg.children.flatMap(node => node.children).find(node => node.attributes.some(a => a.name === "data-kind" && a.value === "box"))!;
  const rect = annotation.children.find(node => node.name === "rect")!;
  expect(Object.fromEntries(rect.attributes.map(a => [a.name, a.value]))).toMatchObject({ x: "160", y: "96", width: "160", height: "160" });
  expect(annotation.attributes.find(a => a.name === "fill")!.value).toBe("none");
  expect(rect.attributes.some(a => a.name === "stroke-dasharray")).toBe(true);
});

// alu74181 uses decorative slanted lines between labels; they cannot short nets.
test("XML annotation lines preserve endpoints without becoming wires", () => {
  const circuit = parseCircuit('<cir><Line x="160 96 224 160"/><R x="160 96 128 96" maxv="5"/><R x="224 160 256 160" maxv="2"/></cir>');
  expect(elementPins(circuit.elements[0]!)).toEqual([]);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.voltages).toEqual([]);
  expect(state.elements.slice(1).map(e => e.voltage)).toEqual([5, 2]);
  const svg = parseXml(renderCircuit(circuit, state));
  const annotation = svg.children.flatMap(node => node.children).find(node => node.attributes.some(a => a.name === "data-kind" && a.value === "line"))!;
  const line = annotation.children.find(node => node.name === "path")!;
  expect(line.attributes.find(a => a.name === "d")!.value).toBe("M160 96L224 160");
});

test.each(['b 0 0 120 80 0', '<cir><Line x="0 0 120 80"/></cir>'])("annotations alone need no electrical nodes", source => {
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  expect(sim.step().elements[0]!.voltages).toEqual([]);
  expect(() => renderCircuit(circuit, sim.snapshot())).not.toThrow();
});
