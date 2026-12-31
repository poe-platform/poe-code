import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

for (const flags of [0, 2, 1024, 2048, 4096]) test(`optocoupler symbol and fixed enclosure flags ${flags}`, () => {
  const circuit = parseCircuit(`<cir><Optocoupler x="320 240 416 240" f="${flags}"/></cir>`);
  const svg = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step()));
  const group = svg.children.flatMap(node => node.children).find(node => node.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
  expect(group.children.find(node => node.name === "title")?.text).toContain("optocoupler");
  const body = group.children.find(node => node.name === "rect")!;
  expect(Object.fromEntries(body.attributes.map(a => [a.name, a.value]))).toMatchObject({ x: "336", y: "224", width: "64", height: "64" });
  // Diode junction, two light arrows and the NPN emitter arrow are distinct symbols.
  expect(group.children.filter(node => node.name === "polygon")).toHaveLength(4);
});

test("optocoupler expansion is charged to the import element limit", () => {
  expect(() => parseCircuit('<cir><Optocoupler x="0 0 96 0"/></cir>', { maxElements: 3 })).toThrow("element limit");
});

for (const content of [
  'ctr="NaN"', 'ctr="-1"', 'dmo="unknown"', 'f="8"', 'unused="1"'
]) test(`rejects unmeasured optocoupler fields ${content}`, () => {
  expect(() => parseCircuit(`<cir><Optocoupler x="0 0 96 0" ${content}/></cir>`)).toThrow();
});
for (const content of [
  '<t ix="1"/>', '<t ix="2" vBE="NaN"/>', '<t ix="2" nn="1 2 3"/>', '<t ix="2"/><t ix="2"/>', '<d ix="0"/>'
]) test(`rejects invalid optocoupler saved state ${content}`, () => {
  expect(() => parseCircuit(`<cir><Optocoupler x="0 0 96 0">${content}</Optocoupler></cir>`)).toThrow();
});
