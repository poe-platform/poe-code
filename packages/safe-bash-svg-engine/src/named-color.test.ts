import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// Compact decoded RGBA controls recorded with Debian librsvg 2.54.7.
const controls = {
  fill: "ZjOZ/2Yzmf8AAAAAAAAAAGYzmf9mM5n/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  background: "AAD//wAA//9mM5n/ZjOZ/wAA//8AAP//ZjOZ/2Yzmf9mM5n/ZjOZ/2Yzmf9mM5n/",
};

test.each([false, true])("renders named purple fills and backgrounds (artwork=%s)", async artwork => {
  for (const color of ["rebeccapurple", "RebeccaPurple", "#663399"]) {
    for (const paint of ["fill", "background"] as const) {
      const source = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><rect width="2" height="2" fill="${paint === "fill" ? color : "blue"}"${artwork ? ' opacity="1"' : ""}/></svg>`;
      const image = decodePng(await renderSvgDocument(source, "png", {
        ...(paint === "background" ? { backgroundColor: color } : {}),
        maxNodes: 2, maxPixels: 12, maxInputBytes: source.length,
      }));
      expect([image.width, image.height]).toEqual([4, 3]);
      expect(Buffer.from(image.data).toString("base64"), `${paint} ${color}`).toBe(controls[paint]);
    }
  }
});

test("normalizes named CSS colors and currentColor without changing paint server IDs", async () => {
  const source = '<svg width="4" height="3" color="RebeccaPurple"><style>stop { stop-color: RebeccaPurple } rect { fill: currentColor }</style><defs><linearGradient id="RebeccaPurple.Paint"><stop/></linearGradient></defs><rect width="2" height="2" style="fill: url(&quot;#RebeccaPurple.Paint&quot;)"/><path d="M3 0V2" stroke="currentColor" stroke-width="2"/></svg>';
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect([...image.data]).toEqual([...Array.from({ length: 8 }, () => [102, 51, 153, 255]).flat(), ...Array(16).fill(0)]);
});
