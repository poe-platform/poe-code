import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { byteChunks, convert } from "./fixtures.js";
import { Budget } from "./budget.js";
import { settings } from "./options.js";
import { Parser } from "./parser.js";
import { Renderer } from "./render.js";

// HTML integer/list and table-cell semantics; explicit labels preserve ordinals
// that CommonMark would otherwise renumber. Spanned slots remain empty in GFM.
const cases = [
  ["zero", '<ol start="0"><li>a<li>b</ol>', "0. a\n1. b\n"],
  ["negative", '<ol start="-1"><li>a<li>b<li>c</ol>', "- -1\\. a\n- 0\\. b\n- 1\\. c\n"],
  ["ten digits", '<ol start="1000000000"><li>a<li>b</ol>', "- 1000000000\\. a\n- 1000000001\\. b\n"],
  ["exact large integer", '<ol start="9007199254740993"><li>a<li>b</ol>', "- 9007199254740993\\. a\n- 9007199254740994\\. b\n"],
  ["integer parsing", '<ol start=" &#43;0003suffix"><li>a<li>b</ol>', "3. a\n4. b\n"],
  ["invalid integer", '<ol start="- x"><li>a<li>b</ol>', "1. a\n2. b\n"],
  ["reversed count", '<ol reversed="false"><li>a<ul><li>nested</ul><li>b</ol>', "- 2\\. a\n\n  - nested\n- 1\\. b\n"],
  ["reversed start and value", '<ol reversed start="0"><li>a<li value="-3">b<li>c</ol>', "- 0\\. a\n- -3\\. b\n- -4\\. c\n"],
  ["value reset", '<ol><li>a<li value="4">b<li>c</ol>', "- 1\\. a\n- 4\\. b\n- 5\\. c\n"],
  ["unordered ignores numbering", '<ul reversed start="9"><li value="4">a<li>b</ul>', "- a\n- b\n"],
  ["colspan", '<table><tr><th colspan="2">AB<th>C<tr><td>a<td>b<td>c</table>', "| AB |  | C |\n| --- | --- | --- |\n| a | b | c |\n"],
  ["rowspan", '<table><tr><th>A<th>B<tr><td rowspan="2">a<td>b<tr><td>c</table>', "| A | B |\n| --- | --- |\n| a | b |\n|  | c |\n"],
  ["row group zero span", '<table><tbody><tr><td rowspan="0">a<td>b<tr><td>c</tbody><tbody><tr><td>d<td>e</tbody></table>', "|  |  |\n| --- | --- |\n| a | b |\n|  | c |\n| d | e |\n"],
  ["alignment", '<table><tr><th align="LEFT">A<th align="center">B<th align="right">C<tr><td>a<td>b<td>c</table>', "| A | B | C |\n| :--- | :---: | ---: |\n| a | b | c |\n"],
  ["combined spans", '<table><tr><th>A<th>B<th>C<tr><td rowspan="2" colspan="2">ab<td>c<tr><td>d<tr><td>e<td>f<td>g</table>', "| A | B | C |\n| --- | --- | --- |\n| ab |  | c |\n|  |  | d |\n| e | f | g |\n"],
  ["ragged row then full row", '<table><tr><th>A<th>B<tr><td>a<tr><td>b<td>c</table>', "| A | B |\n| --- | --- |\n| a |  |\n| b | c |\n"],
  ["zero and invalid colspan", '<table><tr><th colspan="0">A<th colspan="-2">B<tr><td>a<td>b</table>', "| A | B |\n| --- | --- |\n| a | b |\n"],
  ["carry", '<ol start="999999999"><li>a<li>b</ol>', "- 999999999\\. a\n- 1000000000\\. b\n"],
  ["borrow", '<ol reversed start="10"><li>a<li>b</ol>', "- 10\\. a\n- 9\\. b\n"],
  ["negative carry", '<ol reversed start="-9"><li>a<li>b</ol>', "- -9\\. a\n- -10\\. b\n"],
  ["negative borrow", '<ol start="-10"><li>a<li>b</ol>', "- -10\\. a\n- -9\\. b\n"],
  ["ordinary table", '<table><tr><th>A<th>B<tr><td>a<td>b</table>', "| A | B |\n| --- | --- |\n| a | b |\n"],
] as const;

for (const [name, input, expected] of cases) test(`list/table semantics: ${name}`, async () => {
  const actual = await convert(byteChunks(input, 3));
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(actual.stderr, "");
  assert.equal(actual.stdout, expected);
  assert.deepEqual(await readFuseDirectory(actual.context.fs, "/"), []);
  const budget = new Budget(actual.context, settings({})), parser = new Parser(budget);
  await parser.feed(input);
  assert.equal(await new Renderer(budget).document(await parser.finish()), expected);
});

test("expanded table slots count against the cell limit", async () => {
  const input = '<table><tr><th colspan="3">a</table>';
  const result = await convert(input, { limits: { maxTableCells: 2 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /cells limit exceeded/);
  assert.deepEqual(await readFuseDirectory(result.context.fs, "/"), []);
  assert.equal((await convert(input, { limits: { maxTableCells: 3 } })).exitCode, 0);
});

test("long ordinals remain exact across storage leaves and obey output limits", async () => {
  const digits = "9".repeat(4097), input = `<ol start="${digits}"><li>a<li>b</ol>`;
  const actual = await convert(input);
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(actual.stdout, `- ${digits}\\. a\n- 1${"0".repeat(4097)}\\. b\n`);
  const limited = await convert(input, { limits: { maxOutputBytes: 5000 } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.match(limited.stderr, /limit exceeded/);
  assert.deepEqual(await readFuseDirectory(limited.context.fs, "/"), []);
});
