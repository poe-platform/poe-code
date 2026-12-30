import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { parseCircuit } from "./index.js";
import { readLegacyScope, readXmlScope } from "./scopes.js";

// Expected descriptors come from public import/export probes of unchanged files.
test("old waveform scopes retain current and voltage channels, default panel order and labels", () => {
  const s = readLegacyScope('o 9 32 0 2 0.01953125 0.00001220703125'.split(' '), 3);
  expect(s).toMatchObject({ speed: 32, flags: 2, position: 3, label: '', plots: [
    { element: 9, value: 0, scale: .01953125 }, { element: 9, value: 3, scale: .00001220703125 }
  ] });
  expect(readLegacyScope('o 4 16 0 34 5 .00009765625 0 -1 in'.split(' '), 3)).toMatchObject({ flags: 2, position: 0, label: 'in' });
});

test("modern multi-trace dumps retain channel references and escaped labels", () => {
  const s = readLegacyScope('o 11 64 0 4098 40 .000390625 0 2 11 3 input'.split(' '), 0);
  expect(s).toMatchObject({ flags: 2, plots: [{ element: 11, value: 0, scale: 40 }, { element: 11, value: 3, scale: .000390625 }], label: 'input' });
  expect(readLegacyScope('o 0 64 6 4162 .000000002097152 1e-17 0 2 0 2 no\\sEarly\\seffect'.split(' '), 0).label).toBe('no Early effect');
});

test.each([
  ['o 6 64 0 226 5 6.4 0 7', 6, 7, 6.4],
  ['o 47 64 0 4290 7.15972597961874 9.16444925391199 0 2 46 0', 47, 46, 9.16444925391199]
])("XY legacy plot pairs share the final voltage scale: %s", (line, first, second, scale) => {
  expect(readLegacyScope(String(line).split(' '), 0)).toMatchObject({ flags: 194, plots: [
    { element: first, value: 0, scale }, { element: second, value: 0, scale }
  ] });
});

test("manual scales and old power measurement codes survive conversion", () => {
  expect(readLegacyScope('o 9 64 0 17 2.5 .025'.split(' '), 0)).toMatchObject({ flags: 0x200011, plots: [
    { value: 0, scale: 2.5, manualScale: .625, position: 0 }, { value: 3, scale: .025, manualScale: .00625, position: 0 }
  ] });
  expect(readLegacyScope('o 17 64 7 135187 80 .00009765625 0 1 160'.split(' '), 0)).toMatchObject({ flags: 0x220013, plots: [
    { value: 7, scale: 160, manualScale: 20, position: -100 }
  ] });
  expect(readLegacyScope('o 5 64 1 51 .15625 .00001220703125 0 -1 matched'.split(' '), 0)).toMatchObject({ plots: [
    { value: 7, scale: .15625, manualScale: .01953125, position: -100 }
  ] });
});

test("XML color XY scopes retain all channels and manual offsets", () => {
  const scope = readXmlScope(parseXml('<o en="2" sp="64" f="x2000d3" p="0" xy2x="2" xy2y="0" xy2br="4" xy2r="6" xy2g="8" xy2b="10"><p v="0" sc="6.4" ms=".75" mp="-85"/><p e="3" v="3" sc=".0001" ms=".00005" mp="0" f="1"/></o>'));
  expect(scope).toMatchObject({ flags: 0x2000d3, xy: [2, 0, 4, 6, 8, 10], plots: [
    { element: 2, value: 0, scale: 6.4, manualScale: .75, position: -85 }, { element: 3, value: 3, scale: .0001, manualScale: .00005, position: 0, flags: 1 }
  ] });
});

test("parsers keep scopes separate from electrical elements", () => {
  const legacy = parseCircuit('$ 1 .000005\nr 0 0 80 0 0 1000\no 0 64 0 3 5 .05');
  const xml = parseCircuit('<cir><r x="0 0 80 0" r="1000"/><o en="0" sp="64" f="x3" p="0"><p v="0" sc="5"/><p v="3" sc=".05"/></o></cir>');
  expect(legacy.elements).toHaveLength(1);
  expect(xml.elements).toHaveLength(1);
  expect(legacy.scopes).toEqual(xml.scopes);
  expect(legacy.scopes).toHaveLength(1);
});

test.each(['<o en="0" sp="0"/>', '<o en="0"><p v="0" sc="NaN"/></o>', '<o en="0"><p v="0" sc="-1"/></o>', '<o en="0"><p v="0" ms="0"/></o>'])("invalid saved scope is rejected: %s", xml => {
  expect(() => readXmlScope(parseXml(xml))).toThrow('scope');
});

test("scope references and count obey circuit resource bounds", () => {
  expect(() => parseCircuit('<cir><r x="0 0 80 0"/><o en="5"/></cir>')).toThrow('scope');
  expect(() => parseCircuit('<cir><r x="0 0 80 0"/><o en="0"/><o en="0"/></cir>', { maxElements: 1 })).toThrow('scope');
});

test("multi-channel voltage/current traces retain their separate scales", () => {
  const s = readLegacyScope('o 1 64 0 4098 320 .2 0 6 1 3 0 0 0 3 2 0 2 3'.split(' '), 0);
  expect(s.plots.map(p => p.scale)).toEqual([320, .2, 320, .2, 320, .2]);
  const firstCurrent = readLegacyScope('o 5 64 3 4102 320 .2 1 3 5 0 5 3'.split(' '), 0);
  expect(firstCurrent.plots.map(p => p.scale)).toEqual([.2, 320, .2]);
});

test("power and resistance scopes read their extra saved scale", () => {
  expect(readLegacyScope('o 5 64 1 4099 .3125 .00009765625 0 1 .625'.split(' '), 0)).toMatchObject({ label: '', plots: [{ value: 7, scale: .625 }] });
  expect(readLegacyScope('o 0 64 2 4099 160 1.6 1 1 160'.split(' '), 0)).toMatchObject({ label: '', plots: [{ value: 2, scale: 160 }] });
});

test("unused old XY target does not replace a waveform's current channel", () => {
  expect(readLegacyScope('o 49 32 0 35 5 .025 0 0'.split(' '), 0).plots).toMatchObject([{ element: 49, value: 0, scale: 5 }, { element: 49, value: 3, scale: .025 }]);
});

test("XML clears obsolete format flags and preserves manual-scale mode", () => {
  expect(readXmlScope(parseXml('<o en="0" f="x1002"><p v="0" sc="5"/></o>')).flags).toBe(2);
  expect(readXmlScope(parseXml('<o en="0" f="x12"><p v="0" sc="5" ms="1.25"/></o>')).flags).toBe(0x200012);
});

test.each([1, 2, 3])("old scope flags %s retain the circuit's saved current-display choice", flags => {
  for (const header of [0, 1]) {
    const circuit = parseCircuit(`$ ${header} .000005\nr 160 128 288 128 0 1000\no 0 64 0 ${flags} 5 .05`);
    expect(circuit.scopes![0]!.plots.map(p => p.value)).toEqual(header ? [0, 3] : [0]);
  }
});

test.each(['O', 'p', 'M', '211'])("old scopes omit unavailable current traces on %s", type => {
  const circuit = parseCircuit(`$ 1 .000005\n${type} 160 128 288 128 0\no 0 64 0 3 5 .05`);
  expect(circuit.scopes![0]!.plots.map(p => p.value)).toEqual([0]);
});

test.each(['NaN', '-1', '1.5', '4294967296'])("scope flags reject invalid values before bit decoding: %s", flags => {
  expect(() => readLegacyScope(`o 0 64 0 ${flags} 5 .05`.split(' '), 0)).toThrow('scope');
  expect(() => readXmlScope(parseXml(`<o en="0" f="${flags}"><p v="0" sc="5"/></o>`))).toThrow('scope');
});
