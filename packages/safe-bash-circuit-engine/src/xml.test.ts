import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

test("imports the unchanged public XML D latch and its saved outputs", () => {
  // https://www.falstad.com/circuit/circuitjs118/circuits/d-latch.txt
  const source = `<cir f="1" ts="0.000005" ic="10.20027730826997" cb="50" pb="50" vr="5" mts="5e-11">
  <Nand x="128 128 256 128" f="0"/>
  <Nand x="128 288 256 288" f="0" o="5"/>
  <Nand x="256 144 368 144" f="0" o="5"/>
  <Nand x="256 272 368 272" f="0"/>
  <w x="368 144 368 176" f="0"/>
  <w x="368 176 256 240" f="0"/>
  <w x="256 240 256 256" f="0"/>
  <w x="368 272 368 240" f="0"/>
  <w x="368 240 256 176" f="0"/>
  <w x="256 176 256 160" f="0"/>
  <M x="368 144 448 144" f="0"/>
  <M x="368 272 448 272" f="0"/>
  <w x="128 144 96 144" f="0"/>
  <w x="96 144 96 304" f="0"/>
  <w x="96 304 128 304" f="0"/>
  <w x="-16 112 128 112" f="0"/>
  <w x="-16 112 -16 272" f="0"/>
  <I x="-16 272 64 272" f="0" sl="0.5" hi="5"/>
  <w x="64 272 128 272" f="0"/>
  <x x="-116 120 -98 123" f="4" si="24" te="D"/>
  <x x="120 360 192 363" f="4" si="24" te="enable"/>
  <x x="438 122 456 125" f="4" si="24" te="Q"/>
  <x x="438 250 456 253" f="6" si="24" te="Q"/>
  <L x="-16 112 -64 112" f="0" p="1"/>
  <L x="96 304 96 352" f="0" p="1"/>
</cir>`;
  const circuit = parseCircuit(source), state = new CircuitSimulation(circuit).step();
  expect(circuit.elements).toHaveLength(25);
  expect(state.elements[10]!.voltage).toBe(5);
  expect(state.elements[11]!.voltage).toBe(0);
  expect(renderCircuit(circuit, state)).toContain('text-decoration="overline"');
});

test("XML attributes share numeric validation and preserve literal annotation text", () => {
  const circuit = parseCircuit(String.raw`<cir ts="0.00001"><x x="0 0 80 0" f="4" si="16" te="A\sB &amp; 100%"/></cir>`);
  expect(circuit.timeStep).toBe(1e-5);
  expect(circuit.elements[0]!.label).toBe(String.raw`A\sB & 100%`);
  expect(() => parseCircuit('<cir><r x="0 0 80 0" r="NaN"/></cir>')).toThrow("finite number");
  expect(() => parseCircuit('<cir><r x="0 0 80 0" r="-1"/></cir>')).toThrow("positive resistance");
});

test("XML metadata does not turn scope traces into circuit probes", () => {
  const circuit = parseCircuit('<cir><r x="0 0 80 0" r="1000"/><o en="0"><p v="0" sc="5"/></o><adj e="0" ei="0" mn="1" mx="1000"/></cir>');
  expect(circuit.elements.map(e => e.kind)).toEqual(["resistor"]);
});

test("XML loads saved capacitor and inductor states, not the editor's reset preferences", () => {
  // Live imports preserve vd/i even when iv/ic differ; missing saved states are zero.
  const circuit = parseCircuit('<cir><c x="0 0 80 0" c="0.001" iv="2" vd="3"/><l x="0 80 80 80" l="1" ic="0.002" i="0.003"/><c x="0 160 80 160" iv="2"/><l x="0 240 80 240" ic="0.002"/></cir>');
  expect(circuit.elements.map(e => e.params[1])).toEqual([3, 0.003, 0, 0]);
});

test("XML source phase and op-amp gain use explicit attributes", () => {
  const source = parseCircuit('<cir><R x="0 0 -32 0" f="2" wf="1" phaseShift="0"/><a x="0 80 80 80" ga="2000"/></cir>');
  expect(source.elements[0]!.params[4]).toBe(0);
  expect(source.elements[1]!.params).toEqual([15, -15, 2000]);
});

test("XML models cannot silently lose unsupported electrical behavior", () => {
  expect(() => parseCircuit('<cir><l x="0 0 80 0" l="0.1" isat="0.3"/></cir>')).toThrow("isat");
  expect(() => parseCircuit('<cir><c x="0 0 80 0" c="0.001" sr="1"/></cir>')).toThrow("sr");
  expect(() => parseCircuit('<cir><R x="0 0 80 0" ir="1"/></cir>')).toThrow("ir");
  expect(() => parseCircuit('<cir><r x="0 0 80 0" r="1000"><r x="0 0 80 0" r="1"/></r></cir>')).toThrow();
});

test("XML imports reject DTDs, malformed documents and excess elements", () => {
  expect(() => parseCircuit('<!DOCTYPE cir [<!ENTITY e "bad">]><cir><x x="0 0 80 0" te="&e;"/></cir>')).toThrow();
  expect(() => parseCircuit('<cir><r x="0 0 80 0" r="1"></cir>')).toThrow();
  expect(() => parseCircuit('<html/>')).toThrow();
  expect(() => parseCircuit('<cir><r x="0 0 80 0" r="1"/><r x="0 0 80 0" r="1"/></cir>', { maxElements: 1 })).toThrow("element limit");
});
