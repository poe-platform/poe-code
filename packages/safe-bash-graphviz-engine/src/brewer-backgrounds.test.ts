import image from "@poe-code/image-ast";
import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

const colors = [
  ["accent3", "1", "#7fc97f"],
  ["accent3", "3", "#fdc086"],
  ["oranges9", "1", "#fff5eb"],
  ["oranges9", "9", "#7f2704"]
] as const;

test.each(colors)("PNG resolves %s/%s backgrounds", async (scheme, index, rgb) => {
  const source = (color: string, context: string) =>
    `digraph { colorscheme="${context}"; bgcolor="${color}"; size="0.3,0.3!"; a -> b }`;
  const literal = await renderGraph(source(rgb, scheme), "png", "dot", {}, settings({}));
  for (const [color, context] of [[index, scheme], [`/${scheme}/${index}`, ""],
    [`/${scheme}/${index}`, "blues3"]] as const) {
    const actual = await renderGraph(source(color, context), "png", "dot", {}, settings({}));
    expect(actual).toEqual(literal);
    const pixel = (await image(actual).ensureAlpha().raw().toBuffer()).subarray(0, 4);
    expect([...pixel]).toEqual([...Buffer.from(rgb.slice(1) + "ff", "hex")]);
  }
});
