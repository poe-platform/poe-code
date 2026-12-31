import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// The public 555saw output crosses beneath the timer's control terminal.
// Its caption belongs to the open probe endpoint, not the wire's midpoint.
const sawOutput = `O 240 384 468 384 0
165 288 176 304 176 6 0
c 240 384 240 416 0 2e-7 .001
g 240 416 240 432 0`;
const directions = [[228, 0], [-228, 0], [0, 228], [0, -228], [160, 160], [-160, 160], [160, -160], [-160, -160]];

test.each([
  { name: "unchanged 555saw output geometry", source: sawOutput },
  { name: "crowded Chua output leads", source: `O 240 80 304 80 0
O 384 64 304 64 0
O 384 48 304 48 0
w 432 96 256 96 0
w 240 80 240 192 0` },
  ...directions.flatMap(([dx, dy]) => [0, 1].map(flags => ({ name: `output ${dx}/${dy} flags ${flags}`, source: `O 0 0 ${dx} ${dy} ${flags}\ng 0 0 -32 -16 0` })))
])("$name places its caption nearest the probe endpoint", ({ source }) => {
  const circuit = parseCircuit(source), probe = circuit.elements[0]!;
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot()));
  const group = root.children.flatMap(e => e.children).find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
  const caption = group.children.find(e => e.name === "text")!;
  const x = Number(caption.attributes.find(a => a.name === "x")!.value), y = Number(caption.attributes.find(a => a.name === "y")!.value);
  const [sx, sy] = probe.start, [ex, ey] = probe.end;
  expect(Math.hypot(x - ex, y - ey)).toBeLessThan(Math.hypot(x - (sx + ex) / 2, y - (sy + ey) / 2));
});

test("two-terminal voltmeter captions stay between their terminals", () => {
  const circuit = parseCircuit("p 0 0 228 0 1\ng 0 0 -32 -16 0");
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot()));
  const group = root.children.flatMap(e => e.children).find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
  const caption = group.children.find(e => e.name === "text")!;
  expect(Number(caption.attributes.find(a => a.name === "x")!.value)).toBe(114);
});
