import { expect, test } from "vitest";
import image from "@poe-code/image-ast";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { renderGraph, settings } from "./index.js";

const labels = [
  '"iiiiiiiiiiii"',
  '"WWWW"',
  '"Hello world"',
  '<<TABLE BORDER="0" CELLBORDER="1"><TR><TD>iiiiiiiiiiii</TD><TD>42</TD></TR></TABLE>>'
];
const attrs = (element: XmlElement) => Object.fromEntries(element.attributes.map(attr => [attr.name, attr.value]));

for (const font of ["Times", "Courier"]) for (const label of labels) {
  test(`${font} ${label} keeps raster label pixels inside the node`, async () => {
    const source = `digraph G { margin=.3; a[shape=box,fontname=${font},fontsize=16,fontcolor=red,margin=.2,label=${label}] }`;
    const svg = parseXml(new TextDecoder().decode(await renderGraph(source, "svg", "dot", {}, settings({}))));
    let rect: XmlElement | undefined;
    let cells: XmlElement[] = [];
    const walk = (element: XmlElement): void => {
      if (element.name === "g" && attrs(element).class === "node") {
        rect = element.children.find(child => child.name === "rect");
        cells = element.children.filter(child => child.name === "rect" && child !== rect && attrs(child).stroke === "#000000");
      }
      for (const child of element.children) walk(child);
    };
    walk(svg);
    expect(rect).toBeDefined();
    const box = attrs(rect!), viewBox = attrs(svg).viewBox!.split(" ").map(Number);
    const png = await renderGraph(source, "png", "dot", {}, settings({}));
    const { width, height } = await image(png).metadata();
    const data = await image(png).ensureAlpha().raw().toBuffer();
    expect(data.length).toBe(width * height * 4);
    const scale = width / viewBox[2]!;
    let minX = width, maxX = -1;
    for (let at = 0; at < data.length; at += 4) {
      if (data[at]! > 180 && data[at + 1]! < 80 && data[at + 2]! < 80) {
        const x = (at / 4) % width;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x + 1);
        if (cells.length) expect(cells.some(cell => {
          const bounds = attrs(cell);
          return x >= Number(bounds.x) * scale - 1 && x + 1 <= (Number(bounds.x) + Number(bounds.width)) * scale + 1;
        }), `red pixel ${x} crosses a table cell border`).toBe(true);
      }
    }
    expect(maxX).toBeGreaterThanOrEqual(0);
    expect(minX).toBeGreaterThanOrEqual(Number(box.x) * scale - 1);
    expect(maxX).toBeLessThanOrEqual((Number(box.x) + Number(box.width)) * scale + 1);
    await expect(renderGraph(source, "png", "dot", {}, settings({ limits: { maxPixels: width * height - 1 } }))).rejects.toThrow("pixel limit");
    await expect(renderGraph(source, "png", "dot", {}, settings({ limits: { maxOutputBytes: png.length - 1 } }))).rejects.toThrow();
  });
}
