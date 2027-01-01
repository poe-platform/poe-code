import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

test.each([0, 1, 2, 3].flatMap(flags => [2, 10].map(count => ({ flags, count }))))(
  "decade caption clears output pin labels: flags $flags, $count outputs", ({ flags, count }) => {
    const circuit = parseCircuit(`163 296 336 320 336 ${flags} ${count} ${Array(count).fill(0).join(" ")}`);
    const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot()));
    const group = root.children.flatMap(e => e.children).find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
    const texts = group.children.filter(e => e.name === "text");
    const caption = texts.find(e => e.text === "Ring");
    expect(texts.filter(e => e.text?.startsWith("Q"))).toHaveLength(count);
    if (caption) {
      const top = Number(caption.attributes.find(a => a.name === "y")!.value)
        - Number(caption.attributes.find(a => a.name === "font-size")!.value);
      for (const pin of texts.filter(e => e.text?.startsWith("Q"))) {
        expect(top).toBeGreaterThan(Number(pin.attributes.find(a => a.name === "y")!.value));
      }
    }
  }
);

test.each([0, 1, 2, 3].flatMap(flags => [2, 10].map(count => ({ flags, count }))))(
  "ring counter uses an edge marker clear of reset and enable: flags $flags, $count outputs", ({ flags, count }) => {
    const circuit = parseCircuit(`163 296 336 320 336 ${flags} ${count} ${Array(count).fill(0).join(" ")}`);
    const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot()));
    const group = root.children.flatMap(e => e.children).find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
    expect(group.children.some(e => e.name === "text" && e.text === "CLK")).toBe(false);
    const spacing = flags & 1 ? 16 : 32;
    expect(group.children.some(e => e.name === "path" && e.attributes.some(a => a.name === "d"
      && a.value === `M${296 + spacing / 2} ${336 + spacing - 5}l7 5l-7 5`))).toBe(true);
  }
);

test("the timer retains its 555 caption", () => {
  const circuit = parseCircuit("165 296 336 320 336 0");
  expect(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot())).toContain(">555</text>");
});
