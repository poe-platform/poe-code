import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Public live terminal/current measurements; model declarations are data, not elements.
test.each([
  ["", 1.5, .02, .022500005],
  ['vt=".7" be=".2"', .7, .2, .52],
  ['vt="1.5" be="2"', 1.5, 2, 2.250000005]
])("named XML MOSFET model defaults and channel parameters: %s", (attributes, threshold, beta, current) => {
  const circuit = parseCircuit(`<cir><mm nm="power" ${attributes}/><f x="240 240 320 240" mo="power" vt="9" be="9"/><R x="240 240 208 208" maxv="4"/><R x="320 256 352 288" maxv="1"/><R x="320 224 352 256" maxv="3"/></cir>`);
  expect(circuit.elements).toHaveLength(4);
  expect(circuit.elements[0]!.params.slice(0, 2)).toEqual([threshold, beta]);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.current).toBeCloseTo(current, 10);
  expect(state.elements[0]!.currents[2]).toBeCloseTo(current + 1.7143528192808883e-7, 10);
});

test.each([0, 1])("custom MOS models preserve polarity %s, body connections and symbol options", polarity => {
  for (const [attributes, flags, terminals] of [
    ['bd="0"', 0, 3], ['bd="1"', 32, 3], ['bd="1" bt="1"', 96, 4],
    ['bd="0" bt="1"', 0, 3], ['bd="0" dsy="1"', 0, 3], ['bd="0" sb="0" dsy="1"', 4, 3], ['sb="0" bd="1" bt="1"', 0, 3]
  ] as const) {
    const circuit = parseCircuit(`<cir><mm nm="custom" vt=".7" be=".2" ${attributes}/><f x="240 240 320 240" f="${polarity | 100}" mo="custom"/><R x="240 240 208 208" maxv="4"/><R x="320 256 352 288" maxv="1"/><R x="320 224 352 256" maxv="3"/><R x="320 240 380 240" maxv="2"/></cir>`);
    expect(circuit.elements[0]!.flags).toBe(flags | polarity);
    expect(elementPins(circuit.elements[0]!)).toHaveLength(terminals);
    const fet = new CircuitSimulation(circuit).step().elements[0]!;
    expect(fet.current).toBeCloseTo(polarity ? 2e-8 : .52, 10);
    if (!(flags & 32)) expect(fet.currents[2]).toBeCloseTo(fet.current, 12);
  }
});

test("MOS model definitions stay local to their document", () => {
  const circuit = parseCircuit('<cir><mm nm="custom" vt=".7" be=".2" bd="0"/><f x="0 0 80 0" mo="custom"/></cir>');
  expect(circuit.elements[0]!.params.slice(0, 2)).toEqual([.7, .2]);
  expect(() => parseCircuit('<cir><f x="0 0 80 0" mo="custom"/></cir>')).toThrow("model");
});

test.each(['be="0"', 'vt="NaN"', 'sb="2"', 'bd="false"', 'f="1"', 'cgs="1e-11"', 'unknown="1"'])("unsupported or invalid MOS model attributes fail explicitly: %s", attributes => {
  expect(() => parseCircuit(`<cir><mm nm="custom" ${attributes}/><f x="0 0 80 0" mo="custom"/></cir>`)).toThrow();
});

test("custom MOS symbols preserve hidden bulk and visible body diode preferences", () => {
  const draw = (attributes: string): string => {
    const circuit = parseCircuit(`<cir><mm nm="custom" ${attributes}/><f x="0 0 80 0" mo="custom"/></cir>`);
    return renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  };
  expect(draw('sb="0"')).not.toContain('H53V16');
  expect(draw('sb="1"')).toContain('H53V16');
  expect(draw('bd="1" sbd="1"')).toContain('data-body-diode="true"');
  expect(draw('bd="0" sbd="1"')).not.toContain('data-body-diode="true"');
});
