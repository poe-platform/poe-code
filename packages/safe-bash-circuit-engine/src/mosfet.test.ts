import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

test.each([
  ["f 240 240 320 240 0", [[240, 240], [320, 256], [320, 224]]],
  ["f 240 240 160 240 1", [[240, 240], [160, 256], [160, 224]]],
  ["f 240 240 240 320 4", [[240, 240], [224, 320], [256, 320]]],
  ["f 240 240 240 160 5", [[240, 240], [224, 160], [256, 160]]],
  ["f 240 240 320 240 8", [[240, 240], [320, 224], [320, 256]]]
])("MOSFET gate/source/drain posts match live imports: %s", (source, pins) => {
  expect(elementPins(parseCircuit(source).elements[0]!)).toEqual(pins);
});

test.each([
  [0, 0, 0, 2, 1.5, .02, 2e-8],
  [0, 1.5, 0, .5, 1.5, .02, 5e-9],
  [0, 3, 0, .5, 1.5, .02, .0125],
  [0, 3, 0, 2, 1.5, .02, .022500005],
  [0, 4, 0, 5, 1.5, .02, .062500025],
  [0, 0, 0, -2, 1.5, .02, -.002500015],
  [0, 3, 0, -2, 1.5, .02, -.1],
  [1, 0, 0, -2, 1.5, .02, -2e-8],
  [1, 0, 0, 2, 1.5, .02, .002500015],
  [1, 0, 0, 5, 1.5, .02, .122500015],
  [6, 4, 1, 3, -.5, .02, .1],
  [22, 4, 1, 3, 3.25, .05, 2e-8]
])("MOSFET current matches live Falstad: flags=%s gate=%s source=%s drain=%s", (flags, gate, source, drain, threshold, beta, expected) => {
  const circuit = parseCircuit(`f 240 240 320 240 ${flags} ${threshold} ${beta}\nR 240 240 208 240 0 0 40 ${gate} 0\nR 320 256 352 256 0 0 40 ${source} 0\nR 320 224 352 224 0 0 40 ${drain} 0`);
  const state = new CircuitSimulation(circuit).step(), fet = state.elements[0]!;
  expect(fet.voltages).toEqual([gate, source, drain]);
  expect(fet.current).toBeCloseTo(expected!, 12);
  expect(fet.currents[0]).toBe(0);
  expect(fet.currents[1]).toBeCloseTo(-expected!, 12);
  expect(fet.currents[2]).toBeCloseTo(expected!, 12);
  expect(state.elements[3]!.current).toBeCloseTo(-expected!, 12);
  expect(fet.currents.reduce((sum, v) => sum + v, 0)).toBe(0);
  const svg = renderCircuit(circuit, state);
  expect(svg).toContain(`<title>${flags! & 1 ? "P-MOSFET" : "N-MOSFET"}:`);
  expect(svg).not.toContain('style=');
});

test("XML MOSFETs preserve the default analog/digital symbols and reject unimplemented models", () => {
  const circuit = parseCircuit('<cir><f x="0 0 80 0" f="1" mo="default-nodiode" vG="4" vS="1" vD="3"/><f x="0 80 80 80" mo="default-digital"/></cir>');
  expect(circuit.elements[0]!.params.slice(0, 2)).toEqual([1.5, .02]);
  expect(circuit.elements[1]!.flags & 4).toBe(4);
  expect(() => parseCircuit('<cir><f x="0 0 80 0" mo="custom"/></cir>')).toThrow("model");
  expect(() => parseCircuit('f 0 0 80 0 0 1.5 0')).toThrow("beta");
});

test("the unchanged MOS switch example handles its open, isolated gate", () => {
  const circuit = parseCircuit(`$ 1 5.0E-6 10.812258501325767 50 5.0 50
s 288 224 288 304 0 1 false
w 288 128 400 128 0
r 400 128 400 288 0 300.0
w 400 320 400 336 0
f 288 304 400 304 0 1.5
w 288 128 288 224 0
R 288 128 240 128 0 0 40.0 5.0 0.0 0.0 0.5
g 400 336 400 352 0`);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[4]!.voltages[0]).toBe(0);
  expect(state.elements[4]!.current).toBeCloseTo(5e-8 / (1 + 300e-8), 12);
});

test("saved MOSFET threshold labels preserve polarity and hide-values preference", () => {
  const circuit = parseCircuit('f 0 0 80 0 7 3.25');
  const sim = new CircuitSimulation(circuit);
  expect(renderCircuit(circuit, sim.snapshot())).toContain('>-3.25 V</text>');
  expect(renderCircuit({ ...circuit, flags: 17 }, sim.snapshot())).not.toContain('>-3.25 V</text>');
});


test("the unchanged CMOS flip-flop reaches the stable rail state seen in live Falstad", () => {
  const circuit = parseCircuit(`$ 0 5.0E-6 10 50 5.0
f 160 80 208 80 5
f 160 176 208 176 4
w 208 96 208 128 0
w 208 128 208 160 0
f 160 240 208 240 4
w 208 192 208 224 0
g 208 256 208 288 0
w 160 80 160 176 0
f 80 80 128 80 5
w 128 32 128 64 0
w 128 32 208 32 0
w 208 32 208 64 0
R 128 32 80 32 0 0 40.0 5.0 0.0
w 80 80 80 240 0
w 80 240 160 240 0
L 160 176 32 176 0 false true
w 128 96 128 128 0
w 128 128 208 128 0
w 288 240 288 176 0
w 288 176 288 80 0
f 288 80 336 80 5
f 368 80 416 80 5
w 336 96 336 128 0
w 336 128 416 128 0
w 416 96 416 128 0
w 336 64 336 32 0
w 416 64 416 32 0
w 416 32 336 32 0
w 208 32 336 32 0
w 368 80 368 176 0
f 368 176 416 176 4
f 368 240 416 240 4
w 416 192 416 224 0
w 416 128 416 160 0
w 368 240 288 240 0
g 416 256 416 288 0
L 288 240 288 288 0 false true
w 416 128 464 128 0
w 464 128 464 336 0
w 464 336 80 336 0
w 80 336 80 240 0
w 368 176 240 176 0
w 208 128 240 128 0
w 240 128 240 176 0
M 240 176 240 368 0
M 464 336 464 368 0
x 281 328 297 328 0 24 R
x 26 151 42 151 0 24 S
x 202 378 218 378 0 24 Q
x 422 380 438 380 2 24 Q`);
  const state = new CircuitSimulation(circuit).advance(.0001);
  expect(state.elements[44]!.voltage).toBeCloseTo(4.999999500201587, 5);
  expect(state.elements[45]!.voltage).toBeCloseTo(.0000028571425946698792, 5);
});

test.each([
  ['f="0" vt=".7" be=".2"', .7, .2, 0, .52],
  ['f="1" vt=".7" be=".2"', .7, .2, 1, 2e-8],
  ['f="32" vt=".7" be=".2"', .7, .2, 32, .52],
  ['f="0" vt=".7"', .7, .02, 0, .052],
  ['f="0" be=".2"', 1.5, .2, 0, .225000005],
  ['f="0"', 1.5, .02, 0, .022500005],
  ['f="0" mo="default" vt=".7" be=".2"', 1.5, .02, 32, .022500005]
])("XML MOSFET numeric attributes and named model precedence: %s", (attributes, threshold, beta, flags, current) => {
  const circuit = parseCircuit(`<cir><f x="240 240 320 240" ${attributes}/><R x="240 240 208 208" maxv="4"/><R x="320 256 352 288" maxv="1"/><R x="320 224 352 256" maxv="3"/></cir>`);
  expect(circuit.elements[0]!.params).toEqual([threshold, beta]);
  expect(circuit.elements[0]!.flags).toBe(flags);
  const fet = new CircuitSimulation(circuit).step().elements[0]!;
  expect(fet.current).toBeCloseTo(current, 12);
  expect(fet.currents[2]).toBeCloseTo(current + (flags & 32 ? 1.7143528192808883e-7 : 0), 12);
});

test.each([
  [96, "default-nodiode", 0], [32, "default-digital", 4], [96, "default", 32]
])("named XML model %s/%s overrides legacy model flags", (flags, model, effective) => {
  const circuit = parseCircuit(`<cir><f x="240 240 320 240" f="${flags}" mo="${model}"/></cir>`);
  expect(circuit.elements[0]!.flags).toBe(effective);
  expect(elementPins(circuit.elements[0]!)).toHaveLength(3);
});
