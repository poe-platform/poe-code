import { describe, expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

describe.each(["dark", "light"] as const)("%s display terminal colors", theme => {
  test.each([
    { tag: "LEDArray", attributes: 'sx="4" sy="3"', bus: false },
    { tag: "ssd", attributes: '', bus: false },
    { tag: "ssd", attributes: 'di="1" ex="1"', bus: false },
    { tag: "dd", attributes: 'bc="4"', bus: false },
    { tag: "dd", attributes: 'bc="4" bo="2"', bus: true }
  ])("$tag $attributes borders match their own leads", ({ tag, attributes, bus }) => {
    for (const flags of [0, 1, 1024, 2048, 3072, 4096, 5121, 6144, 7169]) {
      const circuit = parseCircuit(`<cir><${tag} x="160 128 224 128" f="${flags}" ${attributes}/></cir>`);
      const state = new CircuitSimulation(circuit).snapshot();
      const pins = elementPins(circuit.elements[0]!);
      for (const offset of [0, 1, 2]) {
        const voltages = pins.map((_, pin) => [5, 0, -5][(pin + offset) % 3]!);
        const root = parseXml(renderCircuit(circuit, { ...state, elements: [{ ...state.elements[0]!, voltages }] }, { theme }));
        const display = root.children.flatMap(e => e.children)
          .find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
        const inherited = display.attributes.find(a => a.name === "stroke")!.value;
        for (const [pin, [x, y]] of pins.entries()) {
          if (bus && pin > 0) continue;
          const terminal = display.children.find(e => e.name === "circle"
            && e.attributes.some(a => a.name === "cx" && a.value === String(x))
            && e.attributes.some(a => a.name === "cy" && a.value === String(y)))!;
          const lead = display.children.find(e => e.name === "path"
            && e.attributes.some(a => a.name === "d" && a.value.startsWith(`M${x} ${y}L`)))!;
          expect(terminal).toBeDefined();
          expect(lead).toBeDefined();
          expect(terminal.attributes.find(a => a.name === "stroke")?.value ?? inherited)
            .toBe(lead.attributes.find(a => a.name === "stroke")!.value);
        }
      }
    }
  });
});
