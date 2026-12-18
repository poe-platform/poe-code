import { expect, test } from "vitest";
import { renderSvgDocument } from "./index.js";

for (const format of ["pdf", "png"] as const) {
  test(`${format}: rejects foreign SVG roots`, async () => {
    await expect(renderSvgDocument('<svg xmlns="urn:foreign" width="8" height="8"/>', format)).rejects.toThrow("Expected SVG document");
  });

  test(`${format}: ignores foreign elements, styles, and qualified attributes`, async () => {
    const expected = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>';
    const source = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:f="urn:foreign" width="8" f:width="99" height="8"><f:style>rect { fill: blue }</f:style><rect width="8" height="8" fill="red" f:fill="green"/><f:rect width="8" height="8" fill="blue"/><f:g><rect width="8" height="8" fill="blue"/></f:g><rect xmlns="" width="8" height="8" fill="blue"/></svg>';
    expect(await renderSvgDocument(source, format)).toEqual(await renderSvgDocument(expected, format));
  });

  test(`${format}: supports prefixed SVG and namespace-free input in both renderers`, async () => {
    for (const opacity of ["1", "0.5"]) {
      const body = `<rect width="8" height="8" fill="red" opacity="${opacity}"/>`;
      const expected = await renderSvgDocument(`<svg width="8" height="8">${body}</svg>`, format);
      expect(await renderSvgDocument(`<s:svg xmlns:s="http://www.w3.org/2000/svg" width="8" height="8"><s:rect width="8" height="8" fill="red" opacity="${opacity}"/></s:svg>`, format)).toEqual(expected);
    }
  });

  test(`${format}: resolves XLink by URI and gives ordinary href precedence`, async () => {
    const prefix = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:l="http://www.w3.org/1999/xlink" width="8" height="8"><defs><rect id="red" width="8" height="8" fill="red"/><rect id="blue" width="8" height="8" fill="blue"/></defs>';
    const expected = await renderSvgDocument(`${prefix}<use href="#red"/></svg>`, format);
    expect(await renderSvgDocument(`${prefix}<use l:href="#red"/></svg>`, format)).toEqual(expected);
    expect(await renderSvgDocument(`${prefix}<use href="#red" l:href="#blue"/></svg>`, format)).toEqual(expected);
  });
}
