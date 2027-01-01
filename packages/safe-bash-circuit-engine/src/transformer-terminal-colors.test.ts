import { describe, expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

describe.each(["light", "dark"] as const)("%s transformer terminal colors", theme => {
  test.each([0, 4])("winding polarity %i keeps all four lead colors independent", flags => {
    const accent = theme === "dark" ? "#60a5fa" : "#2563eb";
    const muted = theme === "dark" ? "#94a3b8" : "#475569";
    for (const coordinates of ["0 0 128 0", "128 0 0 0", "0 64 128 0"]) {
      const circuit = parseCircuit(`<cir><T x="${coordinates}" f="${flags}" wi="64"/></cir>`);
      const pins = elementPins(circuit.elements[0]!);
      for (const [voltages, colors] of [
        [[5, -5, 0, 5], [accent, "#d97706", muted, accent]],
        [[0, 5, -5, 0], [muted, accent, "#d97706", muted]]
      ] as const) {
        const root = parseXml(renderCircuit(circuit, { time: 0, elements: [{
          voltage: 0, voltages, current: 0, currents: [0, 0, 0, 0], charge: 0
        }] }, { theme }));
        const component = root.children.flatMap(e => e.children)
          .find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
        const paths = component.children.filter(e => e.name === "path");
        for (let pin = 0; pin < 4; pin++) {
          const [x, y] = pins[pin]!;
          const leads = paths.filter(e => e.attributes.some(a => a.name === "d" &&
            (pin < 2 ? a.value.startsWith(`M${x} ${y}H`) : a.value.endsWith(`H${x}`))));
          expect(leads.length).toBeGreaterThan(0);
          for (const lead of leads)
            expect(lead.attributes.find(a => a.name === "stroke")?.value).toBe(colors[pin]);
        }
      }
    }
  });
});
