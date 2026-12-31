import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { parseCircuit, CircuitSimulation, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

test.each([
  { name: "bounds-32-32", source: "<cir><R x=\"160 208 128 208\" wf=\"1\" fr=\"100\" maxv=\"5\"/><r x=\"160 208 160 336\" r=\"1000\"/><g x=\"160 336 160 368\"/><Scope x=\"320 240 352 272\" f=\"0\"><o en=\"1\" sp=\"16\" f=\"x3\" p=\"-1\"><p v=\"0\" sc=\"5\"/><p v=\"3\" sc=\".01\"/></o></Scope></cir>" },
  { name: "bounds-64-32", source: "<cir><R x=\"160 208 128 208\" wf=\"1\" fr=\"100\" maxv=\"5\"/><r x=\"160 208 160 336\" r=\"1000\"/><g x=\"160 336 160 368\"/><Scope x=\"320 240 384 272\" f=\"0\"><o en=\"1\" sp=\"16\" f=\"x3\" p=\"-1\"><p v=\"0\" sc=\"5\"/><p v=\"3\" sc=\".01\"/></o></Scope></cir>" },
  { name: "bounds-128-80", source: "<cir><R x=\"160 208 128 208\" wf=\"1\" fr=\"100\" maxv=\"5\"/><r x=\"160 208 160 336\" r=\"1000\"/><g x=\"160 336 160 368\"/><Scope x=\"320 240 448 320\" f=\"0\"><o en=\"1\" sp=\"16\" f=\"x3\" p=\"-1\"><p v=\"0\" sc=\"5\"/><p v=\"3\" sc=\".01\"/></o></Scope></cir>" },
  { name: "bounds--64-32", source: "<cir><R x=\"160 208 128 208\" wf=\"1\" fr=\"100\" maxv=\"5\"/><r x=\"160 208 160 336\" r=\"1000\"/><g x=\"160 336 160 368\"/><Scope x=\"320 240 256 272\" f=\"0\"><o en=\"1\" sp=\"16\" f=\"x3\" p=\"-1\"><p v=\"0\" sc=\"5\"/><p v=\"3\" sc=\".01\"/></o></Scope></cir>" },
  { name: "bounds-64--32", source: "<cir><R x=\"160 208 128 208\" wf=\"1\" fr=\"100\" maxv=\"5\"/><r x=\"160 208 160 336\" r=\"1000\"/><g x=\"160 336 160 368\"/><Scope x=\"320 240 384 208\" f=\"0\"><o en=\"1\" sp=\"16\" f=\"x3\" p=\"-1\"><p v=\"0\" sc=\"5\"/><p v=\"3\" sc=\".01\"/></o></Scope></cir>" },
  { name: "bounds-0-32", source: "<cir><R x=\"160 208 128 208\" wf=\"1\" fr=\"100\" maxv=\"5\"/><r x=\"160 208 160 336\" r=\"1000\"/><g x=\"160 336 160 368\"/><Scope x=\"320 240 320 272\" f=\"0\"><o en=\"1\" sp=\"16\" f=\"x3\" p=\"-1\"><p v=\"0\" sc=\"5\"/><p v=\"3\" sc=\".01\"/></o></Scope></cir>" },
  { name: "bounds-32-0", source: "<cir><R x=\"160 208 128 208\" wf=\"1\" fr=\"100\" maxv=\"5\"/><r x=\"160 208 160 336\" r=\"1000\"/><g x=\"160 336 160 368\"/><Scope x=\"320 240 352 240\" f=\"0\"><o en=\"1\" sp=\"16\" f=\"x3\" p=\"-1\"><p v=\"0\" sc=\"5\"/><p v=\"3\" sc=\".01\"/></o></Scope></cir>" },
  { name: "bounds-64-64", source: "<cir><R x=\"160 208 128 208\" wf=\"1\" fr=\"100\" maxv=\"5\"/><r x=\"160 208 160 336\" r=\"1000\"/><g x=\"160 336 160 368\"/><Scope x=\"320 240 384 304\" f=\"0\"><o en=\"1\" sp=\"16\" f=\"x3\" p=\"-1\"><p v=\"0\" sc=\"5\"/><p v=\"3\" sc=\".01\"/></o></Scope></cir>" },
  { name: "legacy-voltage", source: "$ 1 .000005\nR 160 208 128 208 0 1 100 5 0\nr 160 208 160 336 0 1000\ng 160 336 160 368 0\n403 320 240 448 320 0 1_16_0_4098_5_.01_0_1" },
  { name: "legacy-current", source: "$ 1 .000005\nR 160 208 128 208 0 1 100 5 0\nr 160 208 160 336 0 1000\ng 160 336 160 368 0\n403 320 240 448 320 0 1_16_3_4097_5_.01_0_1" },
  { name: "legacy-both", source: "$ 1 .000005\nR 160 208 128 208 0 1 100 5 0\nr 160 208 160 336 0 1000\ng 160 336 160 368 0\n403 320 240 448 320 0 1_16_0_4099_5_.01_0_2_1_3" },
 ])("embedded scope preserves circuit terminals: $name", ({ source }) => {
  const circuit = parseCircuit(source);
  expect(circuit.elements).toHaveLength(4);
  expect(elementPins(circuit.elements[3]!)).toEqual([]);
  expect(circuit.scopes).toHaveLength(1);
  expect(circuit.scopes![0]!.element).toBe(1);
  expect(circuit.scopes![0]!.embeddedElement).toBe(3);
  const sim = new CircuitSimulation(circuit);
  for (let step = 0; step < 32; step++) {
    const state = sim.step();
    expect(state.elements[3]!.voltages).toEqual([]);
    expect(state.elements[1]!.current).toBeCloseTo(state.elements[1]!.voltage / 1000, 12);
    expect(state.scopes![0]!.samples.length).toBeGreaterThan(0);
  }
  expect(renderCircuit(circuit, sim.snapshot())).not.toContain("NaN");
});

const base = '<cir><b x="0 0 600 400"/><R x="160 208 128 208" maxv="5"/><r x="160 208 160 336" r="1000"/><g x="160 336 160 368"/>';
test("embedded plots occupy their saved rectangle without adding a bottom panel", () => {
  const plain = parseCircuit(base + '</cir>');
  const circuit = parseCircuit(base + '<Scope x="320 240 352 272"><o en="2" sp="16" f="x6" p="-1"><p v="0" sc="5"/></o></Scope></cir>');
  const before = parseXml(renderCircuit(plain, new CircuitSimulation(plain).step()));
  const sim = new CircuitSimulation(circuit); const state = sim.advance(16 * circuit.timeStep);
  const svg = parseXml(renderCircuit(circuit, state));
  expect(svg.attributes.find(a => a.name === "height")!.value).toBe(before.attributes.find(a => a.name === "height")!.value);
  expect(renderCircuit(circuit, state)).toContain('width="32" height="32"');
  expect(renderCircuit(circuit, state)).toContain('data-scope-trace="0"');
  expect(state.elements.slice(0, 4)).toEqual(new CircuitSimulation(plain).advance(16 * plain.timeStep).elements);
});

test.each([
  { name: "unchanged legacy public circuit", source: "$ 1 0.000005 8.281975887399955 50 5 50\nw 112 48 208 48 0\nw 208 48 288 48 0\nw 288 48 384 48 0\nr 112 48 112 176 0 330\nr 208 48 208 176 0 1020\nr 288 48 288 176 0 1020\nr 384 48 384 176 0 320\nc 112 176 208 176 0 0.000018 3.7024016598584764\nc 384 176 288 176 0 0.000018 -0.5571050333713464\nw 384 176 384 240 0\nt 288 256 384 256 0 1 0.6334943517995971 0.6821481504454086 100\nw 208 176 288 256 0\nw 288 176 208 256 0\nt 208 256 112 256 0 1 -3.778790978286727 0.6057588320171579 100\nw 112 176 112 240 0\nR 112 48 64 48 0 0 40 5 0 0 0.5\ng 112 272 112 304 0\ng 384 272 384 304 0\nx 159 212 179 215 4 16 C1\nx 317 213 337 216 4 16 C2\nx 85 260 106 263 4 16 Q1\nx 390 259 411 262 4 16 Q2\n403 192 208 224 240 0 12_256_0_4102_5_0.1_0_2_12_3\n403 272 208 304 240 0 11_256_0_4102_5_0.4_0_2_11_3\n403 320 128 352 160 0 8_128_0_4102_5_0.4_0_2_8_3\n403 144 128 176 160 0 7_128_0_4102_5_0.1_0_2_7_3\no 13 64 6 4099 8.840953122049878 0.0001 0 2 10 6\n" },
  { name: "normalized public XML export", source: "<cir f=\"1\" ts=\"0.000005\" ic=\"382.76258214399064\" cb=\"50\" pb=\"50\" vr=\"5\" mts=\"5e-11\">\n  <w x=\"112 48 208 48\" f=\"0\"/>\n  <w x=\"208 48 288 48\" f=\"0\"/>\n  <w x=\"288 48 384 48\" f=\"0\"/>\n  <r x=\"112 48 112 176\" f=\"0\" r=\"330\"/>\n  <r x=\"208 48 208 176\" f=\"0\" r=\"1020\"/>\n  <r x=\"288 48 288 176\" f=\"0\" r=\"1020\"/>\n  <r x=\"384 48 384 176\" f=\"0\" r=\"320\"/>\n  <c x=\"112 176 208 176\" f=\"0\" c=\"0.000018\" iv=\"0.001\" sr=\"0\" vd=\"3.696243839977241\"/>\n  <c x=\"384 176 288 176\" f=\"0\" c=\"0.000018\" iv=\"0.001\" sr=\"0\" vd=\"-0.5150709597302654\"/>\n  <w x=\"384 176 384 240\" f=\"0\"/>\n  <t x=\"288 256 384 256\" f=\"0\" pn=\"1\" be=\"100\" mo=\"default\" vBE=\"0.6843326600747245\" vBC=\"0.6398952363527721\"/>\n  <w x=\"208 176 288 256\" f=\"0\"/>\n  <w x=\"288 176 208 256\" f=\"0\"/>\n  <t x=\"208 256 112 256\" f=\"0\" pn=\"1\" be=\"100\" mo=\"default\" vBE=\"0.5595083834522178\" vBC=\"-3.821068116599748\"/>\n  <w x=\"112 176 112 240\" f=\"0\"/>\n  <R x=\"112 48 64 48\" f=\"0\" wf=\"0\" maxv=\"5\"/>\n  <g x=\"112 272 112 304\" f=\"0\"/>\n  <g x=\"384 272 384 304\" f=\"0\"/>\n  <x x=\"159 212 179 215\" f=\"4\" si=\"16\" te=\"C1\"/>\n  <x x=\"317 213 337 216\" f=\"4\" si=\"16\" te=\"C2\"/>\n  <x x=\"85 260 106 263\" f=\"4\" si=\"16\" te=\"Q1\"/>\n  <x x=\"390 259 411 262\" f=\"4\" si=\"16\" te=\"Q2\"/>\n  <Scope x=\"192 208 224 240\" f=\"0\">\n    <o en=\"12\" sp=\"256\" f=\"x6\" p=\"-1\">\n      <p v=\"0\" sc=\"5\"/>\n      <p v=\"3\" sc=\"0.1\"/>\n    </o>\n  </Scope>\n  <Scope x=\"272 208 304 240\" f=\"0\">\n    <o en=\"11\" sp=\"256\" f=\"x6\" p=\"-1\">\n      <p v=\"0\" sc=\"5\"/>\n      <p v=\"3\" sc=\"0.4\"/>\n    </o>\n  </Scope>\n  <Scope x=\"320 128 352 160\" f=\"0\">\n    <o en=\"8\" sp=\"128\" f=\"x6\" p=\"-1\">\n      <p v=\"0\" sc=\"5\"/>\n      <p v=\"3\" sc=\"0.4\"/>\n    </o>\n  </Scope>\n  <Scope x=\"144 128 176 160\" f=\"0\">\n    <o en=\"7\" sp=\"128\" f=\"x6\" p=\"-1\">\n      <p v=\"0\" sc=\"5\"/>\n      <p v=\"3\" sc=\"0.1\"/>\n    </o>\n  </Scope>\n  <o en=\"13\" sp=\"64\" f=\"x3\" p=\"0\">\n    <p v=\"6\" sc=\"8.840953122049878\"/>\n    <p e=\"10\" v=\"6\" sc=\"8.840953122049878\"/>\n  </o>\n</cir>\n" },
 ])("embedded and standalone scopes coexist: $name", ({ source }) => {
  const circuit = parseCircuit(source);
  expect(circuit.elements).toHaveLength(26);
  expect(circuit.scopes).toHaveLength(5);
  expect(circuit.scopes!.map(s => s.element)).toEqual([12, 11, 8, 7, 13]);
  expect(circuit.scopes!.slice(0, 4).map(s => s.embeddedElement)).toEqual([22, 23, 24, 25]);
  expect(circuit.scopes![4]!.embeddedElement).toBeUndefined();
  const state = new CircuitSimulation(circuit).step();
  for (const element of state.elements.slice(22)) expect(element.voltages).toEqual([]);
  expect(renderCircuit(circuit, state)).not.toContain("NaN");
});

test.each([[32, 32], [32, 0], [0, 32]])("small embedded scope %ix%i does not clip a maximum label", (width, height) => {
  const circuit = parseCircuit(base + `<Scope x="320 240 ${320 + width} ${240 + height}"><o en="2" sp="16" f="x2" p="-1"><p v="0" sc="5"/></o></Scope></cir>`);
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
  expect(svg).not.toContain("max ");
  expect(svg.includes('data-scope="0"')).toBe(Boolean(width && height));
});

test("small embedded XY plots keep all eight square grid divisions", () => {
  const circuit = parseCircuit('<cir><R x="0 0 64 0" maxv="2"/><R x="0 64 64 64" maxv="3"/><Scope x="128 0 160 32"><o en="0" sp="16" f="x2000d2" p="-1"><p v="0" sc="5" ms="1"/><p e="1" v="0" sc="5" ms="2"/></o></Scope></cir>');
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
  expect(svg).toContain('d="M0 4H32"');
  expect(svg).toContain('d="M4 0V32"');
  expect(svg).toContain('cx="24" cy="10"');
});

test("embedded scopes retain bounded samples and render output", () => {
  const circuit = parseCircuit(base + '<Scope x="320 240 352 272"><o en="2" sp="1" f="x2" p="-1"><p v="0" sc="5"/></o></Scope></cir>');
  const sim = new CircuitSimulation(circuit, { maxScopeSamples: 2 });
  sim.step(); sim.step();
  expect(() => sim.step()).toThrow("scope sample limit");
  expect(() => renderCircuit(circuit, sim.snapshot(), { limits: { maxOutputBytes: 10 } })).toThrow();
});

test("embedded and bottom legacy scopes share the scope-count limit", () => {
  const source = 'r 0 0 64 0 0 1000\n' + 'o 0 16 0 4098 5 .01 0 1\n'.repeat(4) + '403 128 0 160 32 0 0_16_0_4098_5_.01_0_1';
  expect(() => parseCircuit(source, { maxElements: 4 })).toThrow("scope limit");
});

test("metadata before an embedded XML scope does not shift its owner", () => {
  const circuit = parseCircuit('<cir><o en="0" sp="16" f="x2"><p v="0" sc="5"/></o><r x="0 0 64 0" r="1000"/><adj/><Scope x="128 0 160 32"><o en="0" sp="16" f="x2" p="-1"><p v="0" sc="5"/></o></Scope></cir>');
  expect(circuit.scopes![1]!.embeddedElement).toBe(1);
  expect(circuit.elements[1]!.kind).toBe("scope");
});
