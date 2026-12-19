import image from "@poe-code/image-ast";
import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

const colors = [
  ["gold", "#ffd700"],
  ["gray50", "#7f7f7f"],
  ["green", "#00ff00"],
  ["purple", "#a020f0"],
  ["gray", "#c0c0c0"],
  ["transparent", "#00000000"],
  ["none", "#00000000"]
] as const;
const source = (color: string) => `digraph { bgcolor="${color}"; size="0.3,0.3!"; a -> b }`;

test.each(colors)("PNG resolves X11 background %s", async (name, literal) => {
  const actual = await renderGraph(source(name), "png", "dot", {}, settings({}));
  const expected = await renderGraph(source(literal), "png", "dot", {}, settings({}));
  expect(actual).toEqual(expected);
  const pixel = (await image(actual).ensureAlpha().raw().toBuffer()).subarray(0, 4);
  expect([...pixel]).toEqual([...Buffer.from(literal.slice(1).padEnd(8, "f"), "hex")]);
});

test.each(["jpeg", "webp"])("%s encodes X11 gold like its literal RGB control", async format => {
  expect(await renderGraph(source("gold"), format, "dot", {}, settings({})))
    .toEqual(await renderGraph(source("#ffd700"), format, "dot", {}, settings({})));
});

test("neato uses X11 green and retains raster limits", async () => {
  const bytes = await renderGraph(source("green"), "png", "neato", {}, settings({}));
  expect(bytes).toEqual(await renderGraph(source("#00ff00"), "png", "neato", {}, settings({})));
  const { width, height } = await image(bytes).metadata();
  await expect(renderGraph(source("green"), "png", "neato", {}, settings({ limits: { maxPixels: width * height - 1 } })))
    .rejects.toThrow("pixel limit");
  await expect(renderGraph(source("gold"), "png", "dot", {}, settings({ limits: { maxLayoutCost: 0 } })))
    .rejects.toThrow("layout cost limit");
});
