import { describe, expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { parseCircuit, renderCircuit } from "./index.js";

describe.each(["light", "dark"] as const)("%s terminal voltage colors", theme => {
  test.each(["r", "l", "c", "pc", "cr", "m", "d", "z", "LED", "TunnelDiode", "Varactor", "v", "i", "s", "Lamp", "SparkGap"])("%s leads retain their own terminal voltages", name => {
    const accent = theme === "dark" ? "#60a5fa" : "#2563eb";
    const muted = theme === "dark" ? "#94a3b8" : "#475569";
    for (const coordinates of ["0 0 128 0", "128 0 0 0", "0 0 0 128", "0 128 0 0"]) {
      const circuit = parseCircuit(`<cir><${name} x="${coordinates}"/></cir>`);
      for (const [voltages, colors] of [
        [[5, 0], [accent, muted]],
        [[0, 5], [muted, accent]],
        [[-5, 5], ["#d97706", accent]],
        [[5, 5], [accent, accent]]
      ] as const) {
        const root = parseXml(renderCircuit(circuit, { time: 0, elements: [{
          voltage: voltages[0] - voltages[1], voltages, current: 0, currents: [0, 0], charge: 0
        }] }, { theme }));
        const component = root.children.flatMap(e => e.children)
          .find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
        const inherited = component.attributes.find(a => a.name === "stroke")!.value;
        const paths = component.children.flatMap(e => e.children).filter(e => e.name === "path");
        const start = paths.filter(e => e.attributes.some(a => a.name === "d" && a.value.startsWith("M0 0H")));
        const end = paths.filter(e => e.attributes.some(a => a.name === "d" && a.value.endsWith("H128")));
        expect(start.length).toBeGreaterThan(0);
        expect(end.length).toBeGreaterThan(0);
        for (const [leads, color] of [[start, colors[0]], [end, colors[1]]] as const)
          for (const lead of leads) expect(lead.attributes.find(a => a.name === "stroke")?.value ?? inherited).toBe(color);
        if (name === "c" || name === "pc" || name === "cr") {
          const plate = paths.find(e => e.attributes.some(a => a.name === "d" && a.value.includes(name === "cr" ? "M76 -14V14" : name === "pc" ? "Q64 0" : "M68 -13V13")))!;
          expect(plate.attributes.find(a => a.name === "stroke")?.value ?? inherited).toBe(colors[1]);
        }
      }
    }
  });
});


describe.each(["light", "dark"] as const)("%s relay coil terminal colors", theme => {
  test.each([0, 4])("layout %i keeps both coil leads at their terminal voltages", layout => {
    const accent = theme === "dark" ? "#60a5fa" : "#2563eb";
    const muted = theme === "dark" ? "#94a3b8" : "#475569";
    for (const coordinates of ["0 0 128 0", "128 0 0 0", "0 0 0 128", "0 128 0 0"]) {
      for (const box of [0, 2]) {
        const circuit = parseCircuit(`178 ${coordinates} ${layout | box | 16} 1 .2 0 .05 1000000 .02 20 .015 .005 0`);
        for (const [coil, colors] of [
          [[5, 0], [accent, muted]],
          [[0, 5], [muted, accent]],
          [[-5, 5], ["#d97706", accent]],
          [[5, 5], [accent, accent]]
        ] as const) {
          const voltages = [0, 0, 0, ...coil];
          const root = parseXml(renderCircuit(circuit, { time: 0, elements: [{
            voltage: 0, voltages, current: 0, currents: [0, 0, 0, 0, 0], charge: 0
          }] }, { theme }));
          const component = root.children.flatMap(e => e.children)
            .find(e => e.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
          const inherited = component.attributes.find(a => a.name === "stroke")!.value;
          const paths = component.children.flatMap(e => e.children).filter(e => e.name === "path");
          const start = paths.filter(e => e.attributes.some(a => a.name === "d" && a.value.startsWith("M0 32H")));
          const end = paths.filter(e => e.attributes.some(a => a.name === "d" &&
            (layout ? a.value.includes(" 32") && a.value.endsWith("H128") : a.value.endsWith("H0"))));
          expect(start.length).toBeGreaterThan(0);
          expect(end.length).toBeGreaterThan(0);
          for (const [leads, color] of [[start, colors[0]], [end, colors[1]]] as const)
            for (const lead of leads) expect(lead.attributes.find(a => a.name === "stroke")?.value ?? inherited).toBe(color);
        }
      }
    }
  });
});
