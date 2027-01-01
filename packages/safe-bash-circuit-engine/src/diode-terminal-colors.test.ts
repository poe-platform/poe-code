import { describe, expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { parseCircuit, renderCircuit } from "./index.js";

describe.each(["light", "dark"] as const)("%s diode terminal colors", theme => {
  test.each(["d", "z", "LED", "TunnelDiode", "Varactor"])("%s cathode bar and inner lead use cathode voltage", name => {
    const accent = theme === "dark" ? "#60a5fa" : "#2563eb";
    const muted = theme === "dark" ? "#94a3b8" : "#475569";
    for (const coordinates of ["0 0 128 0", "128 0 0 0", "0 0 0 128", "0 128 0 0"]) {
      const circuit = parseCircuit(`<cir><${name} x="${coordinates}"/></cir>`);
      for (const [voltages, color] of [
        [[5, 0], muted], [[0, 5], accent], [[5, -5], "#d97706"], [[5, 5], accent]
      ] as const) {
        const root = parseXml(renderCircuit(circuit, { time: 0, elements: [{
          voltage: voltages[0] - voltages[1], voltages, current: 0, currents: [0, 0], charge: 0
        }] }, { theme }));
        const component = root.children.flatMap(e => e.children)
          .find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
        const inherited = component.attributes.find(a => a.name === "stroke")!.value;
        const paths = component.children.flatMap(e => e.children).filter(e => e.name === "path");
        const cathode = paths.filter(e => e.attributes.some(a => a.name === "d" &&
          (a.value.includes("M74 0H82") || a.value.includes("M74 -12V12") || a.value.includes("M69 -12H74V12H69"))));
        expect(cathode.length).toBeGreaterThan(0);
        for (const path of cathode)
          expect(path.attributes.find(a => a.name === "stroke")?.value ?? inherited).toBe(color);
      }
    }
  });
});
