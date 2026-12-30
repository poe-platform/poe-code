import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Live imports place the first ground bar at the serialized endpoint. The
// public Tesla example includes a 224 px lead, not a fixed-size ground stub.
test.each([16, 32, 224])("ground preserves its %i px lead before drawing the bars", length => {
  const circuit = parseCircuit(`g 592 144 592 ${144 + length} 0`);
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg).toContain(`M0 0H${length}M${length} -10V10M${length + 5} -6V6M${length + 10} -2V2`);
});

test.each([
  { element: 'ThermistorNTC mnt="20" mxt="30" ps=".25"', label: "23 °C" },
  { element: "TunnelDiode", label: "Tunnel diode" },
  { element: "Varactor", label: "4 pF Varactor" },
  { element: "LED", label: "LED" }
])("$element value clears the actual diagonal rail and ground lead", ({ element, label: prefix }) => {
  const circuit = parseCircuit(`<cir><R x="272 128 64 64" maxv="5"/>
    <${element} x="272 128 160 128"/>
    <g x="160 128 300 300"/></cir>`);
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot()));
  const drawing = root.children.find(e => e.name === "g")!;
  const label = drawing.children.flatMap(e => e.children).find(e => e.name === "text" && e.text.startsWith(prefix))!;
  const x = Number(label.attributes.find(a => a.name === "x")!.value);
  const y = Number(label.attributes.find(a => a.name === "y")!.value);
  const halfWidth = Array.from(label.text).length * 3.5 + 3;
  for (const [x1, y1, x2, y2] of [[272, 128, 64, 64], [160, 128, 300, 300]] as const) {
    const left = Math.max(x - halfWidth - 3, Math.min(x1, x2));
    const right = Math.min(x + halfWidth + 3, Math.max(x1, x2));
    if (left > right) continue;
    const lineY = [left, right].map(px => y1 + (px - x1) * (y2 - y1) / (x2 - x1));
    expect(Math.max(...lineY) < y - 15 || Math.min(...lineY) > y + 6).toBe(true);
  }
});
