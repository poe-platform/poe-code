import assert from "node:assert/strict";
import test from "node:test";
import { createHtmlToMarkdownCommand, type HtmlToMarkdownLimits } from "./index.js";
import { convert } from "./fixtures.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Budget } from "./budget.js";
import { settings } from "./options.js";
import { Parser } from "./parser.js";
import { Renderer } from "./render.js";

const cases: readonly [keyof HtmlToMarkdownLimits, number, string][] = [
  ["maxInputBytes", 3, "abcd"], ["maxOutputBytes", 3, "abcd"], ["maxTokenBytes", 5, "<strong>x</strong>"],
  ["maxTokens", 2, "<b>x</b>"], ["maxNodes", 1, "<b>x</b>"], ["maxDepth", 1, "<b><i>x</i></b>"],
  ["maxAttributes", 1, '<a href="/x" title="y">x</a>'],
  ["maxTableCells", 1, "<table><tr><td>x</td><td>y</td></tr></table>"],
  ["maxTableCellBytes", 3, "<table><tr><td>abcdef</td></tr></table>"], ["maxWorkUnits", 8, "abcdefghijklmnop"],
];
for (const [limit, maximum, input] of cases) test(`enforced ${limit}`, async () => {
  const result = await convert(input, { limits: { [limit]: maximum } });
  assert.equal(result.exitCode, 1); assert.match(result.stderr, /limit exceeded/u);
});
for (const maximum of [0, -1, NaN, 1.1]) test(`invalid configured limit ${maximum}`, () => {
  assert.throws(() => createHtmlToMarkdownCommand({ limits: { maxInputBytes: maximum } }), RangeError);
});
test("exact input/output boundary", async () => {
  assert.equal((await convert("abc", { limits: { maxInputBytes: 3, maxOutputBytes: 4 } })).stdout, "abc\n");
  assert.equal((await convert("é", { limits: { maxInputBytes: 2, maxOutputBytes: 2 } })).exitCode, 1);
});
test("diagnostics are byte bounded", async () => {
  const result = await convert("", { limits: { maxDiagnosticBytes: 17 } }, { args: ["--" + "😀".repeat(100)] });
  assert.equal(result.exitCode, 2); assert.ok(Buffer.byteLength(result.stderr) <= 17); assert.ok(!result.stderr.includes("�"));
});
test("file and argument limits reject before opening input", async () => {
  let acquired = 0;
  const source = { [Symbol.asyncIterator]() { acquired++; throw new Error("must not acquire"); } };
  const files = await convert(source, { limits: { maxFiles: 1 } }, { args: ["-", "-"] });
  const args = await convert(source, { limits: { maxArgumentBytes: 3 } }, { args: ["toolong"] });
  assert.equal(files.exitCode, 2); assert.equal(args.exitCode, 2); assert.equal(acquired, 0);
});

for (const [name, html, output] of [
  ["plain", "x", "x\n"],
  ["paragraph", "<p>x</p>", "x\n"],
  ["heading", "<h1>x</h1>", "# x\n"],
  ["paragraphs", "<p>x</p><p>y</p>", "x\n\ny\n"],
  ["UTF-8 paragraph", "<p>é😀</p>", "é😀\n"],
] as const) for (const suffix of ["", " \n\t"]) test(`exact output bytes: ${name}, trailing whitespace ${Boolean(suffix)}`, async () => {
  const maximum = Buffer.byteLength(output);
  const exact = await convert(html + suffix, { limits: { maxOutputBytes: maximum } });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, output);
  assert.equal(exact.bytes.length, maximum);
  const overflow = await convert(html + suffix, { limits: { maxOutputBytes: maximum - 1 } });
  assert.equal(overflow.exitCode, 1);
  assert.match(overflow.stderr, /limit exceeded/u);
  assert.equal(overflow.stdout, "");
});

test("in-memory parser shares the exact final output boundary", async () => {
  const context = (await convert("")).context;
  for (const maximum of [7, 6]) {
    const budget = new Budget(context, settings({ limits: { maxOutputBytes: maximum } }));
    const parser = new Parser(budget);
    await parser.feed("<p>é😀</p> \n\t");
    const rendered = new Renderer(budget).document(await parser.finish());
    if (maximum === 7) assert.equal(await rendered, "é😀\n");
    else await assert.rejects(rendered, /rendered bytes limit exceeded/u);
  }
});

test("file output includes separators in the aggregate byte limit before emitting", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", Buffer.from("<p>x</p>"));
  await writeFuseFile(fs, "/last", Buffer.from("<p>y</p> \n\t"));
  for (const maximum of [5, 4, 3]) {
    const result = await convert("", { limits: { maxOutputBytes: maximum } }, { fs, args: ["first", "last"] });
    assert.equal(result.exitCode, maximum === 5 ? 0 : 1, result.stderr);
    assert.equal(result.stdout, maximum === 5 ? "x\n\ny\n" : "x\n");
    assert.ok(result.bytes.length <= maximum);
  }
});
