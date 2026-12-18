import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test("the pinned AST renders the final ports of a strict edge", async () => {
  const prefix = 'strict digraph { a [shape=record,label="<p> old|<r> new"]; b [shape=record,label="<q> old|<t> new"]; ';
  const limits = settings({});
  const actual = await renderGraph(prefix + "a:p -> b:q; a:r -> b:t }", "plain-ext", "dot", {}, limits);
  const expected = await renderGraph(prefix + "a:r -> b:t }", "plain-ext", "dot", {}, limits);
  expect(new TextDecoder().decode(actual)).toContain('edge "a:r" "b:t" ');
  expect(actual).toEqual(expected);
});
