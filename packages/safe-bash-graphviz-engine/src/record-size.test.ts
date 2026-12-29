import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test.each(["record", "Mrecord"])("reserves space for four %s rows in JSON and SVG", async shape => {
  const source = `digraph { a [shape=${shape},fontsize=18,label="{Row1|Row2|Row3|Row4}"] }`;
  const limits = settings({});
  const json = JSON.parse(new TextDecoder().decode(await renderGraph(source, "json0", "dot", {}, limits)));
  expect(Number(json.objects[0].height) * 72).toBeGreaterThanOrEqual(4 * 18);
  const svg = new TextDecoder().decode(await renderGraph(source, "svg", "dot", {}, limits));
  const baselines = [...svg.matchAll(/<text[^>]* y="([^"]+)"[^>]*>Row\d<\/text>/g)].map(match => Number(match[1]));
  expect(baselines).toHaveLength(4);
  for (let i = 1; i < baselines.length; i++) expect(baselines[i]! - baselines[i - 1]!).toBeGreaterThanOrEqual(18);
});
