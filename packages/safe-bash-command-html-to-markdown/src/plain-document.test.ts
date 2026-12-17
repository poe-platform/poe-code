import assert from "node:assert/strict";
import test from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { StoredTree } from "./stored-tree.js";
import { byteChunks, convert } from "./fixtures.js";

test("bounded plain paragraphs and headings need no stored tree", async t => {
  const allocate = t.mock.method(PagedStorage.prototype, "allocate");
  const blocks = Array.from({ length: 128 }, (_, i) => i % 2 ? `<p>alice ${i}</p>` : `<h2>Chapter ${i}</h2>`);
  const result = await convert(`<html><body>${blocks.join("")}</body></html>`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, blocks.map((_, i) => i % 2 ? `alice ${i}` : `## Chapter ${i}`).join("\n\n") + "\n");
  assert.equal(allocate.mock.callCount(), 0);
});

for (const html of [
  "<p>one</p><p></p><h1>Title</h1><h6>Last</h6>",
  " \n<html><body> <p>  café 😀 中文  </p>\n<h3>Next</h3> </body></html>\n",
  "<p>first</p><p>fish &amp; chips</p>",
  '<p>first</p><p title="late">second</p>',
  "<p>first</p><p><b>bold</b></p>",
  "<p>first</p><h2>unfinished",
  "<p>first</p>outside<p>last</p>",
  "<html><body><p>first</p></html>",
  "<p>first</p><p>a\u00a0b</p>",
  "<p>first</p><p> \n\t </p><h1></h1>",
  "<p>first</p><p>escaped * markdown</p>",
  "<p>first</p><p>" + "x".repeat(4097) + "</p>",
]) test(`plain document matches stored parsing: ${html.slice(-60)}`, async () => {
  const expected = await convert(html, { limits: {} });
  const result = await convert(byteChunks(html, 3));
  assert.equal(result.exitCode, expected.exitCode);
  assert.equal(result.stderr, expected.stderr);
  assert.equal(result.stdout, expected.stdout);
});

test("exceeding the buffer replays the prefix once and continues streaming", async t => {
  const allocate = t.mock.method(PagedStorage.prototype, "allocate");
  const block = `<p>${"x".repeat(4000)}</p>`;
  const html = block.repeat(66) + "<p>tail &amp;</p>";
  const result = await convert(byteChunks(html, 4093));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, ("x".repeat(4000) + "\n\n").repeat(66) + "tail \\&\n");
  assert.ok(allocate.mock.callCount() > 0);
});

test("files, empty documents and shared stdin retain document separators", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", Buffer.from("<p>first</p>"));
  await writeFuseFile(fs, "/empty", Buffer.from("<p></p>"));
  await writeFuseFile(fs, "/last", Buffer.from("<p>last &amp;</p>"));
  const result = await convert(byteChunks("<h2>stdin 😀</h2>"), {}, { fs, args: ["first", "empty", "-", "last", "-"] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "first\n\n## stdin 😀\n\nlast \\&\n");
});

test("configured limits and capability profiles retain the stored parser", async t => {
  const allocate = t.mock.method(PagedStorage.prototype, "allocate");
  for (const limit of ["maxTokens", "maxNodes", "maxWorkUnits", "maxOutputBytes"] as const) {
    for (const capability of [false, true]) {
      const limits = { [limit]: 1 };
      const result = await convert("<p>ok</p>", capability ? {} : { limits }, capability ? { capabilities: { commandLimits: { htmlToMarkdown: limits } } } : {});
      assert.equal(result.exitCode, 1, limit);
      assert.equal(result.stdout, "");
    }
  }
  assert.ok(allocate.mock.callCount() > 0);
  assert.equal((await convert("<p>é</p>", { limits: { maxOutputBytes: 4 } })).stdout, "é\n");
  assert.equal((await convert("<p>é</p>", { limits: { maxOutputBytes: 2 } })).stdout, "");
});

test("a shared memory budget retains the stored allocation path", async t => {
  const allocate = t.mock.method(PagedStorage.prototype, "allocate");
  const result = await convert("<p>ok</p>", {}, { args: [], ...{ memoryBudget: { reserve() { return () => {}; } } } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok\n");
  assert.ok(allocate.mock.callCount() > 0);
});

test("cancelled and invalid UTF8 input never emits a buffered prefix", async () => {
  const controller = new AbortController(), reason = new Error("cancel buffered input");
  let closed = false;
  const input = { async *[Symbol.asyncIterator]() {
    try { yield Buffer.from("<p>first</p>"); controller.abort(reason); yield Buffer.from("<p>last</p>"); }
    finally { closed = true; }
  } };
  let writes = 0;
  await assert.rejects(convert(input, {}, { signal: controller.signal, stdout: { async write() { writes++; } } }), error => error === reason);
  assert.equal(closed, true);
  assert.equal(writes, 0);
  const invalid = await convert(Buffer.concat([Buffer.from("<p>first</p>"), Buffer.from([0xf0, 0x9f])]));
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
});

for (const wrapped of [false, true]) test(`paged plain blocks avoid tree allocation (wrapped=${wrapped})`, async t => {
  const create = t.mock.method(StoredTree.prototype, "create");
  const body = `<p>${"東京 café 🍍 ".repeat(300)}end</p><p></p><h6>Next</h6>`.repeat(90);
  const html = wrapped ? ` \n<html><body>${body}</body></html>\n` : body;
  const result = await convert(byteChunks(html, 4093));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, (`${"東京 café 🍍 ".repeat(300)}end\n\n###### Next\n\n`).repeat(90).slice(0, -1));
  assert.equal(create.mock.callCount(), 0, "plain input must not allocate a stored tree after 256 KiB");
});

test("text-only entities, punctuation and fallback edges match stored rendering", async () => {
  const values = [
    "foo  &amp;  bar", "a  b.", "1. 2)", "fish &amp; chips", "&#65; &#x1f600;",
    "&unknown; &amp;lt;", "&lt;x&gt;", "a&#32;&#32;b", "a&nbsp;b",
    "&#0; &#xD800;", "a&#9;b", "a&#10;b", "a&#127;b", "&#32;edge",
    "edge&#32;", "&#32;", "", " ", " leading", "trailing ", "a\tb",
    "a\nb", "a\u0000b", "a\u0085b", "a\ufeffb", "café 東京 😀",
    "\\![]#_+-={}", "&#96;&#42;&#126;", "***", "<b>nested</b>",
    "x".repeat(4096), "x".repeat(4097), "a" + " ".repeat(4000) + "&amp;b",
    "&#" + "0".repeat(100) + "65;", "&amp".repeat(30),
  ];
  for (const tag of ["p", "h1", "h6"]) for (const value of values) {
    const html = `<${tag}>${value}</${tag}>`;
    const expected = await convert(html, { limits: {} });
    const actual = await convert(byteChunks(html, 17));
    assert.equal(actual.exitCode, expected.exitCode, html);
    assert.equal(actual.stdout, expected.stdout, html);
    assert.equal(actual.stderr, expected.stderr, html);
  }
});

test("entity expansion respects tight configured budgets without output", async () => {
  for (const limit of ["maxTokens", "maxNodes", "maxWorkUnits", "maxOutputBytes"] as const) {
    const result = await convert("<p>first</p><h2>fish &amp; chips!</h2>", { limits: { [limit]: 1 } });
    assert.equal(result.exitCode, 1, limit);
    assert.equal(result.stdout, "", limit);
  }
});
