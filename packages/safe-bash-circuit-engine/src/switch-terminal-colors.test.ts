import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

test.each(["light", "dark"] as const)("%s open switch contacts retain independent terminal colors", theme => {
  const accent = theme === "dark" ? "#60a5fa" : "#2563eb";
  const muted = theme === "dark" ? "#94a3b8" : "#475569";
  for (const [x, y] of [[96, 0], [0, 96], [-96, 0], [0, -96]]) {
    const circuit = parseCircuit(`s 0 0 ${x} ${y} 0 1 false`);
    const state = new CircuitSimulation(circuit).snapshot();
    for (const [voltages, colors] of [
      [[5, 0], [accent, muted]], [[0, 5], [muted, accent]],
      [[-5, 5], ["#d97706", accent]], [[5, -5], [accent, "#d97706"]]
    ] as const) {
      const root = parseXml(renderCircuit(circuit, { ...state, elements: [{ ...state.elements[0]!, voltages }] }, { theme }));
      const component = root.children.flatMap(e => e.children)
        .find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
      const inherited = component.attributes.find(a => a.name === "stroke")!.value;
      const contacts = component.children.flatMap(e => e.children).filter(e => e.name === "circle");
      expect(contacts).toHaveLength(2);
      contacts.forEach((contact, pin) => expect(contact.attributes.find(a => a.name === "stroke")?.value ?? inherited).toBe(colors[pin]));
    }
  }
});
