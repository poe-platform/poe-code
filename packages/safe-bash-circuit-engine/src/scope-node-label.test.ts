import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// The unchanged public delta-PWM circuit names these three observed nodes.
for (const format of ["legacy", "xml"] as const)
for (const theme of ["light", "dark"] as const)
test.each(["difference", "decoded", "encoded"])(`${format} ${theme} scope keeps node name %s`, name => {
  const source = format === "legacy"
    ? `$ 1 .000005\nR 0 0 -64 0 0 0 40 5\n207 0 0 0 -32 0 ${name}\no 1 64 0 4098 5 .05 0 1`
    : `<cir><R x="0 0 -64 0" maxv="5"/><ln x="0 0 0 -32" te="${name}"/><o en="1" sp="64" f="x2"><p v="0" sc="5"/></o></cir>`;
  const circuit = parseCircuit(source);
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step(), { theme }));
  const panel = root.children.find(e => e.attributes.some(a => a.name === "data-scope" && a.value === "0"))!;
  expect(panel.children.find(e => e.name === "text")!.text).toBe(name);
});

test("explicit scope title takes precedence over the observed node name", () => {
  const circuit = parseCircuit("$ 1 .000005\nR 0 0 -64 0 0 0 40 5\n207 0 0 0 -32 0 decoded\no 1 64 0 34 5 .05 0 -1 Custom");
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step()));
  const panel = root.children.find(e => e.attributes.some(a => a.name === "data-scope"))!;
  expect(panel.children.find(e => e.name === "text")!.text).toBe("Custom");
});

test("unnamed component scopes keep their existing title", () => {
  const circuit = parseCircuit("$ 1 .000005\nR 0 0 -64 0 0 0 40 5\no 0 64 0 4098 5 .05 0 1");
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step()));
  const panel = root.children.find(e => e.attributes.some(a => a.name === "data-scope"))!;
  expect(panel.children.find(e => e.name === "text")!.text).toBe("rail · 1");
});

test("node-derived scope titles remain escaped SVG text", () => {
  const circuit = parseCircuit("$ 1 .000005\nR 0 0 -64 0 0 0 40 5\n207 0 0 0 -32 0 <script>&\no 1 64 0 4098 5 .05 0 1");
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
  const panel = parseXml(svg).children.find(e => e.attributes.some(a => a.name === "data-scope"))!;
  expect(panel.children.find(e => e.name === "text")!.text).toBe("<script>&");
  expect(svg).not.toContain("<script>");
});
