import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Public canvas measurements place label centers at their saved decoration endpoints.
test.each([[448, 672, 672], [384, 672, 672], [416, 640, 645], [416, 704, 699]])(
  "named terminal at %s,%s preserves the measured text center", (x, y, centerY) => {
    const circuit = parseCircuit(`<cir><ln x="416 672 ${x} ${y}" te="write"/></cir>`);
    const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step()));
    const group = root.children.find(e => e.name === "g")!.children.find(e => e.attributes.some(a => a.name === "data-kind" && a.value === "label"))!;
    const text = group.children.find(e => e.name === "text")!;
    const attr = (name: string): string => text.attributes.find(a => a.name === name)!.value;
    expect(attr("text-anchor")).toBe("middle");
    expect(Number(attr("x"))).toBe(x);
    expect(Number(attr("y")) - 4).toBe(centerY);
    const lead = group.children.find(e => e.name === "g")!.children.find(e => e.name === "path")!;
    const length = Number(lead.attributes.find(a => a.name === "d")!.value.split("H")[1]);
    expect(length).toBeGreaterThan(0);
    expect(length).toBeLessThan(22);
  }
);

test.each([["write", "bursts"], ["read", "steady"]])("unchanged FIFO labels %s and %s do not collide", (name, annotation) => {
  const circuit = parseCircuit(`<cir><ln x="416 672 448 672" te="${name}"/><x x="470 677 518 680" f="4" si="16" te="${annotation}"/></cir>`);
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step()));
  const text = root.children.find(e => e.name === "g")!.children.flatMap(e => e.children).find(e => e.name === "text" && e.text === name)!;
  const attr = (key: string): string => text.attributes.find(a => a.name === key)!.value;
  const width = name.length * Number(attr("font-size")) * .65;
  const right = Number(attr("x")) + (attr("text-anchor") === "middle" ? width / 2 : attr("text-anchor") === "end" ? 0 : width);
  expect(right).toBeLessThanOrEqual(469);
});


test.each(["write", "THIS_IS_A_LONG_NET_NAME"])("loaded label %s animates only along its visible lead", name => {
  const circuit = parseCircuit(`<cir><R x="0 0 -40 0" maxv="5"/><ln x="0 0 80 0" te="${name}"/>
    <ln x="0 100 -40 100" te="${name}"/><r x="0 100 80 100" r="1000"/><g x="80 100 80 132"/></cir>`);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[1]!.current).toBeCloseTo(.005, 12);
  const root = parseXml(renderCircuit(circuit, state));
  const group = root.children.find(e => e.name === "g")!.children.find(e => e.attributes.some(a => a.name === "data-element" && a.value === "1"))!;
  const leadGroup = group.children.find(e => e.name === "g")!;
  const lead = leadGroup.children.find(e => e.name === "path")!;
  const length = Number(lead.attributes.find(a => a.name === "d")!.value.split("H")[1]);
  const dots = leadGroup.children.filter(e => e.name === "circle");
  expect(dots).toHaveLength(length > 8 ? 1 : 0);
  for (const dot of dots) expect(Number(dot.attributes.find(a => a.name === "cx")!.value)).toBeLessThanOrEqual(length);
});
