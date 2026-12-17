import assert from "node:assert/strict";
import test from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs";
import { byteChunks, convert } from "./fixtures.js";
import { StoredParser } from "./stored-parser.js";
import { StoredTree } from "./stored-tree.js";

const body = `<p>${"x".repeat(4000)}</p>`.repeat(66);
const markdown = ("x".repeat(4000) + "\n\n").repeat(66).slice(0, -1);

test("paged replay handles split wrappers and whole groups of empty blocks", async t => {
  const create = t.mock.method(StoredTree.prototype, "create");
  const empty = "<p></p>".repeat(2400);
  const result = await convert(byteChunks(" ".repeat(16380) + `<html><body>${empty}${body}${empty}<h1>Last</h1>${empty}</body></html>\n`, 4093));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, markdown + "\n# Last\n");
  assert.equal(create.mock.callCount(), 0);
});

for (const tail of [
  "<p>unfinished",
  "<p><b>bold</b></p>",
  "</body><p>outside</p>",
  "<html><body><p>nested wrapper</p></body></html>",
  "<p>interior\ufeffBOM</p>",
]) test(`unsupported paged tail replays source once without provisional writes: ${tail}`, async t => {
  const html = `<html><body>${body}<p>fish &amp; chips!</p>${tail}</body></html>`;
  const expected = await convert(html, { limits: {} });
  const stores = new Set<PagedStorage>();
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    stores.add(this);
    return allocate.call(this, length);
  });
  const finish = StoredParser.prototype.finish;
  let parsed = false, opened = 0;
  t.mock.method(StoredParser.prototype, "finish", async function (this: StoredParser) {
    const root = await finish.call(this); parsed = true; return root;
  });
  const output: Uint8Array[] = [];
  const input = { async *[Symbol.asyncIterator]() {
    assert.equal(++opened, 1, "stdin cannot be reopened for fallback");
    yield* byteChunks(html, 4093);
  } };
  const result = await convert(input, {}, { stdout: { async write(bytes) {
    assert.equal(parsed, true, "provisional Markdown must not escape before fallback completes");
    output.push(bytes.slice());
  } } });
  assert.equal(result.exitCode, expected.exitCode, result.stderr);
  assert.equal(result.stderr, expected.stderr);
  assert.equal(Buffer.concat(output).toString(), expected.stdout);
  assert.equal(stores.size, 1, "fallback must reuse the source backing store");
});

test("known unsupported prefixes enter stored parsing before input ends", async t => {
  const feed = t.mock.method(StoredParser.prototype, "feed");
  const result = await convert({ async *[Symbol.asyncIterator]() {
    yield Buffer.from('<div title="unsupported">' + body);
    assert.ok(feed.mock.callCount() > 0);
    yield Buffer.from("</div>");
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, markdown);
});

test("paged files, empty documents and repeated stdin keep their boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", Buffer.from(body));
  await writeFuseFile(fs, "/empty", Buffer.from("<p></p>".repeat(38000)));
  await writeFuseFile(fs, "/last", Buffer.from("<p>last &amp;</p>"));
  const entries = await readFuseDirectory(fs, "/");
  const result = await convert(byteChunks(body, 4093), {}, { fs, args: ["first", "empty", "-", "last", "-"] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, markdown + "\n" + markdown + "\nlast \\&\n");
  assert.deepEqual(await readFuseDirectory(fs, "/"), entries);
});

for (const outcome of ["invalid UTF8", "input failure", "source spill", "render spill", "replay read", "abort"] as const) {
  test(`paged ${outcome} closes backing and input without provisional output`, async t => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(outcome);
    const allocate = PagedStorage.prototype.allocate;
    t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
      Reflect.set(this, "maxPages", 1);
      return allocate.call(this, length);
    });
    let opened = 0, released = 0, inputClosed = false, consumed = false, writes = 0, observed: unknown;
    const create = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), write = fs.write!.bind(fs);
    fs.createAnonymous = async (...args) => { opened++; return create(...args); };
    fs.release = async (...args) => { released++; return release(...args); };
    fs.write = async (...args) => {
      if (outcome === "source spill" || (outcome === "render spill" && consumed)) throw reason;
      return write(...args);
    };
    if (outcome === "replay read") t.mock.method(PagedStorage.prototype, "read", async () => { throw reason; });
    const input = { async *[Symbol.asyncIterator]() {
      try {
        yield* byteChunks(body, 4093);
        consumed = true;
        if (outcome === "abort") { controller.abort(reason); yield Buffer.from("<p>tail</p>"); }
        else if (outcome === "input failure") throw reason;
        else if (outcome === "invalid UTF8") yield Buffer.from([0xf0, 0x9f]);
      } finally { inputClosed = true; }
    } };
    const invocation = convert(input, {}, { fs, signal: controller.signal, onInternalError(error) { observed = error; }, stdout: { async write() { writes++; } } });
    if (outcome === "abort") await assert.rejects(invocation, error => error === reason);
    else {
      const result = await invocation;
      assert.equal(result.exitCode, 1, outcome);
      if (outcome !== "invalid UTF8") assert.equal(observed, reason);
    }
    assert.equal(writes, 0);
    assert.equal(inputClosed, true);
    assert.ok(opened > 0);
    assert.equal(released, opened);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}

test("paged conversion observes cancellation during replay", async t => {
  const controller = new AbortController(), reason = new Error("cancel replay");
  const read = PagedStorage.prototype.read;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, at: number, length: number) {
    const bytes = await read.call(this, at, length);
    controller.abort(reason);
    return bytes;
  });
  let writes = 0;
  await assert.rejects(convert(body, {}, { signal: controller.signal, stdout: { async write() { writes++; } } }), error => error === reason);
  assert.equal(writes, 0);
});

test("late entities and punctuation stay paged across input and replay boundaries", async t => {
  const create = t.mock.method(StoredTree.prototype, "create");
  const prefix = "<html><body>" + Array.from({ length: 16999 }, (_, i) => `<p>alice ${i}</p>`).join("");
  const html = prefix + "<p>fish &amp; chips</p><h2>1. foo  &amp;  bar!</h2></body></html>";
  const result = await convert({ async *[Symbol.asyncIterator]() {
    yield* byteChunks(prefix + "<p>fish &am", 16384);
    yield Buffer.from("p; chips</p><h2>1. foo  &amp;  bar!</h2></body></html>");
  } });
  assert.ok(html.length > 256 * 1024);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, Array.from({ length: 16999 }, (_, i) => `alice ${i}`).join("\n\n") + "\n\nfish \\& chips\n\n## 1\\. foo \\& bar\\!\n");
  assert.equal(create.mock.callCount(), 0);
});

test("entity split across a replay page stays on the plain path", async t => {
  const create = t.mock.method(StoredTree.prototype, "create");
  const prefix = "<p>" + "a".repeat(4070) + "</p>";
  const html = prefix.repeat(4) + "<p>" + "b".repeat(16384 - prefix.length * 4 - 5) + "&amp;</p>" + body;
  const expected = await convert(html, { limits: {} });
  create.mock.resetCalls();
  const result = await convert(byteChunks(html, 4093));
  assert.equal(result.stdout, expected.stdout);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(create.mock.callCount(), 0);
});
