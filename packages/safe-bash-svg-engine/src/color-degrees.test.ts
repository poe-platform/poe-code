import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// Compact decoded RGBA controls recorded with Debian librsvg 2.54.7.
const controls = [
  [120, "AP8A/wD/AP8AAAAAAAAAAAD/AP8A/wD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "AAD//wAA//8A/wD/AP8A/wAA//8AAP//AP8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/"],
  [240, "AAD//wAA//8AAAAAAAAAAAAA//8AAP//AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "AAD//wAA//8AAP//AAD//wAA//8AAP//AAD//wAA//8AAP//AAD//wAA//8AAP//"],
] as const;

test.each([false, true])("renders degree and unitless HSL fills and backgrounds (artwork=%s)", async artwork => {
  for (const [hue, fill, background] of controls) {
    for (const unit of ["", "deg"]) {
      for (const paint of ["fill", "background"] as const) {
        const color = `hsl(${hue}${unit},100%,50%)`;
        const source = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><rect width="2" height="2" fill="${paint === "fill" ? color : "blue"}"${artwork ? ' opacity="1"' : ""}/></svg>`;
        const image = decodePng(await renderSvgDocument(source, "png", {
          ...(paint === "background" ? { backgroundColor: color } : {}), maxNodes: 2, maxPixels: 12,
        }));
        expect([image.width, image.height]).toEqual([4, 3]);
        expect(Buffer.from(image.data).toString("base64"), `${paint} ${color}`).toBe(paint === "fill" ? fill : background);
      }
    }
  }
});

test.each([false, true])("preserves invalid hue-unit background diagnostics (artwork=%s)", async artwork => {
  const source = `<svg width="4" height="3"><rect width="2" height="2"${artwork ? ' opacity="1"' : ""}/></svg>`;
  for (const hue of ["120px", "120degg", "120 deg"]) {
    await expect(renderSvgDocument(source, "png", { backgroundColor: `hsl(${hue},100%,50%)` }))
      .rejects.toThrow("Invalid SVG background color");
  }
});

test("discards invalid hue-unit primitive paint", async () => {
  const image = decodePng(await renderSvgDocument('<svg width="4" height="3"><rect width="2" height="2" fill="hsl(120px,100%,50%)"/></svg>', "png"));
  expect([...image.data]).toEqual(Array.from({ length: 12 }, (_, index) => index < 8 && index % 4 < 2
    ? [0, 0, 0, 255] : [0, 0, 0, 0]).flat());
});

test.each([false, true])("normalizes degree hues from CSS and inherited currentColor (artwork=%s)", async artwork => {
  for (const color of ["HSL(-240DEG,100%,50%)", "hsla(480deg,100%,50%,1)"]) {
    const source = `<svg width="4" height="3" color="${color}"><style>rect { fill: currentColor }</style><rect width="2" height="2"${artwork ? ' opacity="1"' : ""}/></svg>`;
    const image = decodePng(await renderSvgDocument(source, "png"));
    expect(Buffer.from(image.data).toString("base64")).toBe(controls[0][1]);
  }
});

test("normalizes gradient stop hues without changing paint references", async () => {
  const source = '<svg width="4" height="3"><defs><linearGradient id="Green"><stop stop-color="hsl(120deg,100%,50%)"/></linearGradient></defs><rect width="2" height="2" fill="url(#Green)"/></svg>';
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect(Buffer.from(image.data).toString("base64")).toBe(controls[0][1]);
});
