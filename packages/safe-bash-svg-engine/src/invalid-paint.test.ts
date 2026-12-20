import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { parseXml } from "@poe-code/xml-ast";
import { renderSvgDocument } from "./index.js";
import { svgStyles } from "./style.js";

// Decoded RGBA controls recorded with Debian librsvg 2.54.7.
test.each(["invalid", "#12", "rgb(255,0)", "rgba(1,2,3,4,5)"])("discards invalid fill %s before inheritance", async fill => {
  for (const inherited of [false, true]) for (const artwork of [false, true]) {
    const rect = `<rect width="2" height="2" fill="${fill}"${artwork ? ' opacity="1"' : ""}/>`;
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3">${inherited ? `<g fill="red">${rect}</g>` : rect}</svg>`;
    const image = decodePng(await renderSvgDocument(source, "png", {
      maxNodes: inherited ? 3 : 2, maxInputBytes: source.length, maxPixels: 12,
    }));
    expect([image.width, image.height]).toEqual([4, 3]);
    expect([...image.data]).toEqual(Array.from({ length: 12 }, (_, index) => index < 8 && index % 4 < 2
      ? [inherited ? 255 : 0, 0, 0, 255] : [0, 0, 0, 0]).flat());
  }
});

test.each(["fill", "stroke", "color"])("discards invalid %s declarations before choosing the cascade winner", property => {
  const root = parseXml(`<svg><rect ${property}="invalid" style="${property}:#12"/></svg>`);
  const rect = root.children[0]!;
  expect(svgStyles(root)(rect, { [property]: "red" })[property]).toBe("red");
  expect(svgStyles(root)(rect, {})[property]).toBeUndefined();
  expect(svgStyles(root, `rect { ${property}:blue; ${property}:rgb(255,0) !important }`)(rect, { [property]: "red" })[property]).toBe("blue");
});

test("retains earlier valid inline paint and presentation paint", () => {
  const root = parseXml('<svg><rect fill="blue" style="fill:invalid !important"/><rect style="fill:red; fill:#12"/></svg>');
  const styles = svgStyles(root);
  expect(styles(root.children[0]!, {}).fill).toBe("blue");
  expect(styles(root.children[1]!, {}).fill).toBe("red");
});

test("keeps invalid paint subject to input, element, node and pixel limits", async () => {
  const source = `<svg width="4" height="3"><rect width="2" height="2" fill="${"x".repeat(4096)}"/></svg>`;
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect([...image.data.slice(0, 4)]).toEqual([0, 0, 0, 255]);
  for (const options of [{ maxInputBytes: source.length - 1 }, { maxElementBytes: 4096 }, { maxNodes: 1 }, { maxPixels: 11 }]) {
    await expect(renderSvgDocument(source, "png", options)).rejects.toThrow();
  }
});

test("does not hide unrelated rendering failures", async () => {
  await expect(renderSvgDocument('<svg width="4" height="3"><path fill="invalid" d="L1 1"/></svg>', "png"))
    .rejects.toThrow("SVG path must begin with moveto");
});
