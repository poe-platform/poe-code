import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Live 211/aout imports have one high-impedance terminal. The far endpoint is
// a drawing anchor, even when a different voltage source occupies it.
test.each([false, true])("audio output preserves its capture metadata and draws no current (XML %s)", xml => {
  const circuit = parseCircuit(xml
    ? '<cir><aout x="0 0 96 0" du="2" sa="22050" la="7"/><r x="0 0 -64 0" r="1000"/><R x="-64 0 -96 0" maxv="5"/><R x="96 0 128 0" maxv="2"/></cir>'
    : '211 0 0 96 0 0 2 22050 7\nr 0 0 -64 0 0 1000\nR -64 0 -96 0 0 0 40 5\nR 96 0 128 0 0 0 40 2');
  expect(circuit.elements[0]).toMatchObject({ kind: "audio-output", params: [2, 22050, 7] });
  expect(elementPins(circuit.elements[0]!)).toEqual([[0, 0]]);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]).toMatchObject({ voltage: 5, voltages: [5], current: 0, currents: [0] });
  expect(state.elements[1]!.current).toBe(0);
  const svg = parseXml(renderCircuit(circuit, state));
  const output = svg.children.flatMap(node => node.children).find(node => node.attributes.some(a => a.name === "data-kind" && a.value === "audio-output"))!;
  expect(output.children.find(node => node.name === "text")!.text).toBe("Audio 7");
});

test("audio output 1 uses the standard Audio Out label", () => {
  const circuit = parseCircuit('211 0 0 96 0 0 1 8000 1\nR 0 0 -32 0 0 0 40 5');
  expect(renderCircuit(circuit, new CircuitSimulation(circuit).step())).toContain('>Audio Out</text>');
});

test.each(['211 0 0 96 0 0 -1 8000 1', '211 0 0 96 0 0 1 0 1', '<cir><aout x="0 0 96 0" sa="NaN"/></cir>'])("invalid capture metadata fails instead of entering simulation", source => {
  expect(() => parseCircuit(source)).toThrow(/audio|finite/);
});
