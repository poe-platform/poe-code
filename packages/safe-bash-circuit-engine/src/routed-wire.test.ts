import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

const source = (route: string, flags = 0, extra = ""): string => `<cir><R x="160 128 112 128" maxv="5"/>
<rw x="160 128 320 192" f="${flags}">${route}</rw><r x="320 192 384 192" r="1000"/><g x="384 192 384 224"/>${extra}</cir>`;

test.each([
  ["160,128;240,128;240,192;320,192", "M160 128L240 128L240 192L320 192"],
  ["160,128;240,160;320,192", "M160 128L240 160L320 192"],
  ["", "M160 128L320 128L320 192"],
  ["160,128", "M160 128L320 128L320 192"],
  ["160,128;240,128;288,192", "M160 128L320 128L320 192"],
  ["128,128;240,128;320,192", "M160 128L320 128L320 192"]
])("routed wire preserves measured path or endpoint fallback: %s", (route, path) => {
  const circuit = parseCircuit(source(route)), sim = new CircuitSimulation(circuit), state = sim.step();
  expect(circuit.elements).toHaveLength(4);
  expect(elementPins(circuit.elements[1]!)).toEqual([[160, 128], [320, 192]]);
  expect(state.elements[1]!.voltages).toEqual([5, 5]);
  expect(state.elements[1]!.current).toBeCloseTo(.005, 12);
  expect(state.elements[2]!.current).toBeCloseTo(.005, 12);
  expect(renderCircuit(circuit, state)).toContain(`d="${path}"`);
});

test.each([200, 240])("routed-wire intermediate coordinate %s does not create an electrical junction", x => {
  const circuit = parseCircuit(source("160,128;240,128;240,192;320,192", 0, `<r x="${x} 128 ${x} 64" r="1000"/><g x="${x} 64 ${x} 32"/>`));
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[2]!.current).toBeCloseTo(.005, 12);
  expect(state.elements[4]!.current).toBe(0);
});

test.each([[0, ""], [1, "5 mA"], [2, "5 V"], [3, "5 mA 5 V"]] as const)("routed-wire flags %s show %s", (flags, label) => {
  const circuit = parseCircuit(source("160,128;240,128;240,192;320,192", flags));
  const xml = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step()));
  const wire = xml.children.find(e => e.name === "g")!.children.find(e => e.attributes.some(a => a.name === "data-kind" && a.value === "wire"))!;
  expect(wire.children.filter(e => e.name === "text").map(e => e.text).join(" ")).toBe(label);
});

test("routed-wire bends are included in rendering bounds and current dots follow their path", () => {
  const circuit = parseCircuit(source("160,128;160,-400;320,-400;320,192")), sim = new CircuitSimulation(circuit);
  const positions = new Set<string>();
  for (let i = 0; i < 50; i++) {
    const xml = parseXml(renderCircuit(circuit, sim.step()));
    const height = Number(xml.attributes.find(a => a.name === "height")!.value);
    expect(height).toBeGreaterThan(700);
    const wire = xml.children.find(e => e.name === "g")!.children.find(e => e.attributes.some(a => a.name === "data-kind" && a.value === "wire"))!;
    const dot = wire.children.find(e => e.name === "circle")!;
    const x = Number(dot.attributes.find(a => a.name === "cx")!.value), y = Number(dot.attributes.find(a => a.name === "cy")!.value);
    expect(x === 160 && y <= 128 && y >= -400 || x === 320 && y <= 192 && y >= -400 || y === -400 && x >= 160 && x <= 320).toBe(true);
    positions.add(`${x},${y}`);
  }
  expect(positions.size).toBeGreaterThan(1);
});

test.each(["160,128;bad,128;320,192", "160,128;240;320,192", "160,128;240,Infinity;320,192", "160,128;240,1000001;320,192"])("reject invalid routed-wire coordinate %s", route => {
  expect(() => parseCircuit(source(route))).toThrow("routed wire");
});

test("routed wire retains XML content and attribute validation", () => {
  expect(() => parseCircuit('<cir><rw x="0 0 80 80"><w x="0 0 80 80"/></rw></cir>')).toThrow("nested content");
  expect(() => parseCircuit('<cir><rw x="0 0 80 80" resistance="10"/></cir>')).toThrow("unsupported attribute");
});
