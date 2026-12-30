import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

test.each([
  [0, 5, ""], [1, 5, "5 mA"], [2, 5, "5 V"], [3, 5, "5 mA 5 V"],
  [0, -5, ""], [1, -5, "5 mA"], [2, -5, "-5 V"], [3, -5, "5 mA -5 V"]
])("wire flag %s at %s V displays %s, even with hidden component values", (flags, voltage, label) => {
  for (const header of [1, 17]) for (const source of [
    `$ ${header} .000005 1 50 5\nR 0 0 -32 0 0 0 40 ${voltage} 0\nw 0 0 80 0 ${flags}\nr 80 0 80 80 0 1000\ng 80 80 80 112 0`,
    `<cir f="${header}"><R x="0 0 -32 0" maxv="${voltage}"/><w x="0 0 80 0" f="${flags}"/><r x="80 0 80 80" r="1000"/><g x="80 80 80 112"/></cir>`
  ]) {
    const circuit = parseCircuit(source), state = new CircuitSimulation(circuit).step();
    expect(state.elements[1]!.voltage).toBe(0); // Wire voltage drop is not the voltage label.
    const svg = parseXml(renderCircuit(circuit, state));
    const wire = svg.children.find(e => e.name === "g")!.children.find(e => e.attributes.some(a => a.name === "data-kind" && a.value === "wire"))!;
    expect(wire.children.filter(e => e.name === "text").map(e => e.text).join(" ")).toBe(label);
  }
});
