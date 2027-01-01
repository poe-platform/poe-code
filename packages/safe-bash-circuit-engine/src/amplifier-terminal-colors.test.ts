import { describe, expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

describe.each(["light", "dark"] as const)("%s amplifier terminal colors", theme => {
  test.each(["a", "Comparator", "nor"])("%s inputs and output retain their terminal colors", name => {
    const accent = theme === "dark" ? "#60a5fa" : "#2563eb";
    const muted = theme === "dark" ? "#94a3b8" : "#475569";
    for (const coordinates of ["0 0 128 0", "128 0 0 0", "0 0 0 128", "0 128 0 0"]) {
      for (const flags of name === "Comparator" ? [0, 4] : [0, 1, 2, 3]) {
        const circuit = parseCircuit(`<cir><${name} x="${coordinates}" f="${flags}"/></cir>`);
        const element = circuit.elements[0]!;
        const dx = element.end[0] - element.start[0], dy = element.end[1] - element.start[1];
        const pins = elementPins(element, circuit.flags);
        for (const [voltages, colors] of [
          [[5, 0, -5], [accent, muted, "#d97706"]],
          [[0, -5, 5], [muted, "#d97706", accent]],
          [[-5, 5, 0], ["#d97706", accent, muted]]
        ] as const) {
          const root = parseXml(renderCircuit(circuit, { time: 0, elements: [{
            voltage: voltages[0] - voltages[1], voltages, current: 0, currents: [0, 0, 0], charge: 0
          }] }, { theme }));
          const component = root.children.flatMap(e => e.children)
            .find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
          const inherited = component.attributes.find(a => a.name === "stroke")!.value;
          const paths = component.children.flatMap(e => e.children).filter(e => e.name === "path");
          for (let terminal = 0; terminal < 3; terminal++) {
            const pin = pins[terminal]!;
            const offset = ((pin[1] - element.start[1]) * dx - (pin[0] - element.start[0]) * dy) / 128;
            const leads = paths.filter(e => e.attributes.some(a => a.name === "d" &&
              (terminal === 2 ? a.value.endsWith(" 0H128") : a.value.includes(`M0 ${offset}H`))));
            expect(leads.length).toBeGreaterThan(0);
            for (const lead of leads)
              expect(lead.attributes.find(a => a.name === "stroke")?.value ?? inherited).toBe(colors[terminal]);
          }
        }
      }
    }
  });
});
