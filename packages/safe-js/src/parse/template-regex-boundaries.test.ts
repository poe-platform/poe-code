import { expect, it } from "vitest";
import { run } from "../run.js";

// Recorded with Node.js v26.15.0.
it.each([
  { source: "return `${/'/.test(\"'\")}`;", expected: "true" },
  { source: "return `${/\"/.test('\"')}`;", expected: "true" },
  { source: "return `${/}/.test('}')}`;", expected: "true" },
  { source: "return `${/{/.test('{')}`;", expected: "true" },
  { source: "return `${/`/.test('x')}`;", expected: "false" },
  { source: "return `${/[}'\"`]/.test('}')}`;", expected: "true" },
  { source: "return `${/\\//.test('/')}`;", expected: "true" },
  { source: "return `head${/}/.test('}')}middle${6 / 2}tail`;", expected: "headtruemiddle3tail" },
  { source: "return `${`inner${/}/.test('}')}`}outer`;", expected: "innertrueouter" },
  { source: "const tag=(parts,...values)=>[Array.from(parts),Array.from(parts.raw),values]; return tag`a${/}/.test('}')}b${6 / 2}c`;", expected: [["a", "b", "c"], ["a", "b", "c"], [true, 3]] },
  { source: "return `${6 /* } ' ` */ / 2}`;", expected: "3" },
  { source: "return `${6 // } ' `\n / 2}`;", expected: "3" },
  { source: "return `${({value: /}/.test('}')}).value}`;", expected: "true" }
])("preserves template substitution boundaries: $source", async ({ source, expected }) => {
  expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
});
