import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { Budget } from "./budget.js";
import { byteChunks, convert } from "./fixtures.js";
import { settings } from "./options.js";
import { Parser } from "./parser.js";
import { Renderer } from "./render.js";
import { StoredBuilder } from "./stored-builder.js";

const html = '<a href="/a"><p>one</p><p>two</p></a>';
const markdown = '[one](</a>)\n\n[two](</a>)\n';

for (const [name, input, expected] of [
  ["paragraphs", html, markdown],
  ["inline formatting", '<a href="/a"><p><strong>one</strong></p><p><em>two</em></p></a>', '[**one**](</a>)\n\n[*two*](</a>)\n'],
  ["empty paragraphs", '<a href="/a"><p>one</p><p></p><p>two</p></a>', markdown],
  ["title and Unicode", '<a href="/é" title="Read &quot;this&quot;"><p>😀</p><p>é</p></a>', '[😀](</é> "Read \\"this\\"")\n\n[é](</é> "Read \\"this\\"")\n'],
  ["inline anchor", 'before<a href="/a"> one<br>two </a>after', 'before [one  \ntwo](</a>) after\n'],
  ["blocked destination", '<a href="javascript:bad"><p>one</p><p>two</p></a>', 'one\n\ntwo\n'],
  ["stored text boundary", `<a href="/a"><p>${"x".repeat(2047)}</p><p>two</p></a>`, `[${"x".repeat(2047)}](</a>)\n\n[two](</a>)\n`],
] as const) test(`block link: ${name}`, async () => {
  const result = await convert(byteChunks(input, 7));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
});

test("in-memory parser clients preserve paragraph links", async () => {
  const context = (await convert("")).context, budget = new Budget(context, settings({}));
  const parser = new Parser(budget);
  await parser.feed(html);
  assert.equal(await new Renderer(budget).document(await parser.finish()), markdown);
});

test("repeated link wrappers are bounded before any document output", async () => {
  const result = await convert(html, { limits: { maxOutputBytes: Buffer.byteLength(markdown) - 1 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /rendered bytes limit/);
  assert.equal(result.stdout, "");
  assert.deepEqual(await readFuseDirectory(result.context.fs, "/"), []);
});

test("a work limit reached while wrapping the second paragraph emits no document", async t => {
  const work = Budget.prototype.work, write = StoredBuilder.prototype.write;
  let used = 0, links = 0, beforeSecondLink = 0;
  t.mock.method(Budget.prototype, "work", function (this: Budget, amount: number) {
    used += amount;
    return work.call(this, amount);
  });
  t.mock.method(StoredBuilder.prototype, "write", async function (this: StoredBuilder, value: string) {
    if (value === "[" && ++links === 2) beforeSecondLink = used;
    return write.call(this, value);
  });
  assert.equal((await convert(html, { limits: {} })).stdout, markdown);
  assert.ok(beforeSecondLink > 0);
  t.mock.restoreAll();
  const result = await convert(html, { limits: { maxWorkUnits: beforeSecondLink + 1 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /work limit/);
  assert.equal(result.stdout, "");
  assert.deepEqual(await readFuseDirectory(result.context.fs, "/"), []);
});

test("cancellation during repeated link wrapping stops rendering", async t => {
  const controller = new AbortController(), reason = new Error("stop wrapping");
  const write = StoredBuilder.prototype.write;
  let links = 0, writesAfterAbort = 0, output = 0;
  t.mock.method(StoredBuilder.prototype, "write", async function (this: StoredBuilder, value: string) {
    if (controller.signal.aborted) writesAfterAbort++;
    if (value === "[" && ++links === 2) controller.abort(reason);
    return write.call(this, value);
  });
  await assert.rejects(convert(html, {}, {
    signal: controller.signal,
    stdout: { write: async () => { output++; } },
  }), error => error === reason);
  assert.equal(links, 2);
  assert.equal(writesAfterAbort, 0);
  assert.equal(output, 0);
});
