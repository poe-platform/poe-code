import { describe, expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { parseCircuit, renderCircuit } from "./index.js";

describe.each(["light", "dark"] as const)("%s optocoupler terminal colors", theme => {
  test.each(["cathode", "emitter"])("%s symbol follows its own terminal voltage", terminal => {
    const accent = theme === "dark" ? "#60a5fa" : "#2563eb";
    const muted = theme === "dark" ? "#94a3b8" : "#475569";
    for (const flags of [0, 1024, 2048, 3072]) {
      const circuit = parseCircuit(`<cir><Optocoupler x="0 0 96 0" f="${flags}"/></cir>`);
      const point = (x: number, y: number): string => `${flags & 1024 ? 96 - x : x} ${flags & 2048 ? 32 - y : y}`;
      for (const [voltages, colors] of [
        [[5, 0, 5, -5], [accent, muted, accent, "#d97706"]],
        [[0, -5, 0, 5], [muted, "#d97706", muted, accent]],
        [[-5, 5, 5, 0], ["#d97706", accent, accent, muted]]
      ] as const) {
        const root = parseXml(renderCircuit(circuit, { time: 0, elements: [{
          voltage: voltages[0] - voltages[1], voltages, current: 0, currents: [0, 0, 0, 0], charge: 0
        }] }, { theme }));
        const component = root.children.flatMap(e => e.children)
          .find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
        const inherited = component.attributes.find(a => a.name === "stroke")!.value;
        if (terminal === "cathode") {
          for (const segment of [`M${point(0, 32)}L${point(28, 32)}`, `M${point(20, 23)}L${point(36, 23)}`]) {
            const path = component.children.find(e => e.name === "path" && e.attributes.some(a => a.name === "d" && a.value.includes(segment)))!;
            expect(path).toBeDefined();
            expect(path.attributes.find(a => a.name === "stroke")?.value ?? inherited).toBe(colors[1]);
          }
        } else {
          const arrow = component.children.find(e => e.name === "polygon" && e.attributes.some(a => a.name === "points" && a.value.startsWith(point(72, 32))))!;
          expect(arrow).toBeDefined();
          expect(arrow.attributes.find(a => a.name === "fill")?.value).toBe(colors[3]);
          expect(arrow.attributes.find(a => a.name === "stroke")?.value ?? inherited).toBe(colors[3]);
        }
      }
    }
  });
});
