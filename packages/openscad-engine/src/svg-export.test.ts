import { expect, test } from "vitest";
import { exportGeometry } from "./export.js";
import type { Region } from "./mesh.js";
import { parseXml } from "./xml.js";
import { GeometryBudget } from "./geometry-budget.js";

const region: Region = { dimension: 2, contours: [[[0,0],[40,0],[40,30],[0,30]],[[10,10],[10,20],[30,20],[30,10]]] };

// Recorded OpenSCAD 2026.11-RC1 exports of the same rectangular profile.
test.each([
  { name: "default outline", svg: {}, viewBox: "-1 -31 42 32", fill: "none", stroke: "black", width: "0.35" },
  { name: "red fill", svg: { fill: true, fillColor: "red", stroke: false }, viewBox: "0 -30 40 30", fill: "red", stroke: "none", width: "0.35" },
  { name: "thick outline", svg: { strokeWidth: 10 }, viewBox: "-5 -35 50 40", fill: "none", stroke: "black", width: "10" },
  { name: "default white fill", svg: { fill: true }, viewBox: "-1 -31 42 32", fill: "white", stroke: "black", width: "0.35" }
])("exports native SVG drawing settings: $name", async fixture => {
  const output = new TextDecoder().decode(await exportGeometry(region, { format: "svg", svg: fixture.svg }));
  const parser = parseXml(output, new GeometryBudget({})); let step = parser.next();
  while (!step.done) step = parser.next();
  const document = step.value, path = document.children.find(node => node.name === "path")!;
  expect(document.attributes.viewBox).toBe(fixture.viewBox);
  const [, , width, height] = fixture.viewBox.split(" ");
  expect(document.attributes.width).toBe(`${width}mm`);
  expect(document.attributes.height).toBe(`${height}mm`);
  expect(path.attributes.fill).toBe(fixture.fill);
  expect(path.attributes.stroke).toBe(fixture.stroke);
  expect(path.attributes["stroke-width"]).toBe(fixture.width);
  expect(path.attributes["fill-rule"]).toBe("evenodd");
});

test("encloses fractional geometry and its stroke without changing coordinates", async () => {
  const output = new TextDecoder().decode(await exportGeometry({ dimension: 2, contours: [[[0.2,0.2],[1.2,0.2],[1.2,1.2]]] }, { format: "svg" }));
  expect(output).toContain('viewBox="0 -2 2 2"');
  expect(output).toContain("M0.2 0.2");
});

test("accepts named and hexadecimal colors and bounds serialized output", async () => {
  const options = { format: "svg" as const, svg: { fill: true, fillColor: "#abc", strokeColor: "DarkBlue" } };
  const bytes = await exportGeometry(region, options), output = new TextDecoder().decode(bytes);
  expect(output).toContain('fill="#abc"');
  expect(output).toContain('stroke="DarkBlue"');
  await expect(exportGeometry(region, { ...options, maxOutputBytes: bytes.length - 1 })).rejects.toThrow("output byte limit");
});

test.each([{ strokeWidth: -1 }, { strokeWidth: Infinity }, { fillColor: "unknown" }, { strokeColor: "url(https://example.com)" }])("rejects invalid SVG style: %j", async svg => {
  await expect(exportGeometry(region, { format: "svg", svg })).rejects.toThrow();
});
