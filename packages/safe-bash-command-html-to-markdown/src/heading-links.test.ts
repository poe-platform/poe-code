import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { Budget } from "./budget.js";
import { byteChunks, convert } from "./fixtures.js";
import { evalSyncHtmlToMarkdown } from "./index.js";
import { settings } from "./options.js";
import { Parser } from "./parser.js";
import { Renderer } from "./render.js";
import { StoredBuilder } from "./stored-builder.js";

test("a link wrapping a heading preserves its block marker", async () => {
  const result = await convert('<a href="/story" title="Read more"><h2>Title</h2></a>');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '## [Title](</story> "Read more")\n');
});

for (const level of [1, 2, 3, 4, 5, 6]) for (const [label, rendered] of [
  ["Title", "Title"],
  ["<em>New</em> story", "*New* story"],
  ["<code>a  b</code>", "`a  b`"],
]) test(`h${level} retains linked ${label}`, async () => {
  const link = '<a href="/story" title="Read more">';
  const expected = `${"#".repeat(level)} [${rendered}](</story> "Read more")\n`;
  for (const html of [
    `${link}<h${level}>${label}</h${level}></a>`,
    `<h${level}>${link}${label}</a></h${level}>`,
  ]) {
    for (const options of [{}, { limits: {} }]) for (const input of [html, byteChunks(html)]) {
      const result = await convert(input, options);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
      assert.deepEqual(await readFuseDirectory(result.context.fs, "/"), []);
    }
    const budget = new Budget((await convert("")).context, settings({})), parser = new Parser(budget);
    await parser.feed(html);
    assert.equal(await new Renderer(budget).document(await parser.finish()), expected);
    const sync = evalSyncHtmlToMarkdown(Buffer.from(html), []);
    if (sync !== undefined) assert.equal(sync, expected);
  }
});

for (const [name, html, expected] of [
  ["literal hashes", '<a href="/a">## Title</a>', '[\\#\\# Title](</a>)\n'],
  ["heading hashes", '<a href="/a"><h2>## Title</h2></a>', '## [\\#\\# Title](</a>)\n'],
  ["mixed blocks", '<a href="/a">before<h2>Title</h2><p>one</p><p>two</p><h3>Next</h3>after</a>', '[before](</a>)\n\n## [Title](</a>)\n\n[one](</a>)\n\n[two](</a>) \n\n### [Next](</a>)\n\n[after](</a>)\n'],
  ["nested blocks", '<a href="/a"><div><h2>Title</h2><p>Text</p></div></a>', '## [Title](</a>)\n\n[Text](</a>)\n'],
  ["surrounding text", 'before<a href="/a"><h2>Title</h2></a>after', 'before\n\n## [Title](</a>)\n\nafter\n'],
  ["whitespace", '<a href="/a"> \n<h2> Title </h2>\n <h3>Next</h3> </a>', '## [Title](</a>)\n\n### [Next](</a>)\n'],
  ["inline wrapper", '<a href="/a"><span><h2>Title</h2></span></a>', '## [Title](</a>)\n'],
  ["ordinary heading", '<h2>Title</h2>', '## Title\n'],
  ["inline link", '<p><a href="/a">Title</a></p>', '[Title](</a>)\n'],
  ["paragraph link", '<a href="/a"><p>one</p><p>two</p></a>', '[one](</a>)\n\n[two](</a>)\n'],
  ["blocked link", '<a href="javascript:x"><h2>Title</h2></a>', '## Title\n'],
] as const) test(`heading link control: ${name}`, async () => {
  const result = await convert(byteChunks(html));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
  const budget = new Budget(result.context, settings({})), parser = new Parser(budget);
  await parser.feed(html);
  assert.equal(await new Renderer(budget).document(await parser.finish()), expected);
  const sync = evalSyncHtmlToMarkdown(Buffer.from(html), []);
  if (sync !== undefined) assert.equal(sync, expected);
});

const boundedHtml = '<a href="/é" title="Read"><h2><code>a  b</code> 😀</h2><h3>Next</h3></a>';
const boundedMarkdown = '## [`a  b` 😀](</é> "Read")\n\n### [Next](</é> "Read")\n';

test("projected heading links enforce exact output bytes and clean up", async () => {
  const size = Buffer.byteLength(boundedMarkdown);
  const exact = await convert(byteChunks(boundedHtml), { limits: { maxOutputBytes: size } });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, boundedMarkdown);
  const short = await convert(boundedHtml, { limits: { maxOutputBytes: size - 1 } });
  assert.equal(short.exitCode, 1);
  assert.equal(short.stdout, "");
  assert.match(short.stderr, /rendered bytes limit/);
  assert.deepEqual(await readFuseDirectory(short.context.fs, "/"), []);
});

test("heading link work limits and cancellation emit no partial document", async t => {
  const work = Budget.prototype.work, write = StoredBuilder.prototype.write;
  let used = 0, beforeLink = 0;
  t.mock.method(Budget.prototype, "work", function (this: Budget, amount: number) {
    used += amount;
    return work.call(this, amount);
  });
  t.mock.method(StoredBuilder.prototype, "write", async function (this: StoredBuilder, value: string) {
    if (value === "[") beforeLink ||= used;
    return write.call(this, value);
  });
  assert.equal((await convert(boundedHtml, { limits: {} })).stdout, boundedMarkdown);
  assert.ok(beforeLink > 0);
  t.mock.restoreAll();
  const limited = await convert(boundedHtml, { limits: { maxWorkUnits: beforeLink } });
  assert.equal(limited.exitCode, 1);
  assert.match(limited.stderr, /work limit/);
  assert.equal(limited.stdout, "");
  assert.deepEqual(await readFuseDirectory(limited.context.fs, "/"), []);
  const controller = new AbortController(), reason = new Error("stop heading link");
  t.mock.method(StoredBuilder.prototype, "write", async function (this: StoredBuilder, value: string) {
    if (value === "[") controller.abort(reason);
    return write.call(this, value);
  });
  await assert.rejects(convert(boundedHtml, {}, {
    signal: controller.signal,
    stdout: { write: async () => assert.fail("partial document") },
  }), error => error === reason);
});
