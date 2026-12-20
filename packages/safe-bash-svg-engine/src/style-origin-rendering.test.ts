import { describe, expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

describe.each([false, true])("CSS origin precedence (artwork: %s)", artwork => {
  test.each([
    ["embedded vs type", ".a { fill:red }", "", "rect { fill:blue }", [255, 0, 0, 255]],
    ["embedded vs class", ".a { fill:red }", "", ".a { fill:blue }", [255, 0, 0, 255]],
    ["embedded vs ID", ".a { fill:red }", "", "#r { fill:blue }", [255, 0, 0, 255]],
    ["inline vs type", "", "fill:red", "rect { fill:blue }", [255, 0, 0, 255]],
    ["inline vs class", "", "fill:red", ".a { fill:blue }", [255, 0, 0, 255]],
    ["inline vs ID", "", "fill:red", "#r { fill:blue }", [255, 0, 0, 255]],
    ["important author vs normal user", "rect { fill:red !important }", "", "#r { fill:blue }", [255, 0, 0, 255]],
    ["important user vs important author", "#r { fill:red !important }", "", "rect { fill:blue !important }", [0, 0, 255, 255]],
    ["important user vs important inline", "", "fill:red !important", "rect { fill:blue !important }", [0, 0, 255, 255]],
    ["important user vs normal inline", "", "fill:red", "rect { fill:blue !important }", [0, 0, 255, 255]],
    ["inline priority within author origin", "#r { fill:blue }", "fill:red", "rect { fill:green }", [255, 0, 0, 255]],
    ["presentation attribute fallback", "", "", "", [0, 128, 0, 255]],
    ["user overrides presentation attribute", "", "", "rect { fill:blue }", [0, 0, 255, 255]],
    ["author source order", ".a { fill:blue } .a { fill:red }", "", "#r { fill:green }", [255, 0, 0, 255]],
    ["user source order", "", "", "rect { fill:green } rect { fill:blue }", [0, 0, 255, 255]],
  ])("%s", async (_label, author, inline, stylesheet, color) => {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><style>${author}</style><rect class="a" id="r" width="12" height="8" fill="green" style="${inline}"/>${artwork ? '<path d="M0 0A1 1 0 0 0 0 0"/>' : ""}</svg>`;
    const image = decodePng(await renderSvgDocument(source, "png", { stylesheet }));
    expect([image.width, image.height]).toEqual([12, 8]);
    for (let offset = 0; offset < image.data.length; offset += 4) {
      expect([...image.data.slice(offset, offset + 4)]).toEqual(color);
    }
  });
});
