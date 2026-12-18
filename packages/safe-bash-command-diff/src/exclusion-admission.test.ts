import assert from "node:assert/strict";
import test from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, ToolError } from "safe-bash-diff-engine/shared";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { flags } from "./diff-options.js";
import { filesystem, run } from "./helpers.test-support.js";
import { StoredExclusions } from "./stored-exclusions.js";
import { GlobText } from "./stored-glob.js";

for (const { name, pattern, limit, admitted, initial, count } of [
  { name: "64 bytes with one byte remaining", pattern: "x".repeat(64), limit: 1, admitted: "" },
  { name: "exhausted pattern count", pattern: "x".repeat(64), limit: 128, admitted: "", initial: "a", count: 1 },
  { name: "multibyte encoding", pattern: "é", limit: 1, admitted: "" },
  { name: "aggregate bytes", pattern: "é", limit: 2, admitted: "", initial: "a" },
  { name: "later chunk", pattern: "x".repeat(8192), limit: 4096, admitted: "x".repeat(4096) },
  { name: "surrogate pair across chunk boundary", pattern: "x".repeat(4095) + "😀", limit: 4098, admitted: "x".repeat(4095) },
  { name: "unpaired high surrogate", pattern: "\ud800", limit: 2, admitted: "" },
  { name: "unpaired low surrogate", pattern: "\udc00", limit: 2, admitted: "" },
]) test(`CLI exclusions admit storage before writing: ${name}`, async t => {
  const fs = await filesystem();
  t.after(() => fs.destroy());
  let reserved = 0, registrations = 0;
  const context: CommandContext = {
    command: "diff", args: [], fs, cwd: "/work", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup() { registrations++; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
  };
  const budget = new Budget(context, { maxExcludePatterns: count ?? 10, maxExcludePatternBytes: limit });
  const exclusions = new StoredExclusions(budget);
  t.after(() => budget.close());
  if (initial) await exclusions.load(flags(["-x", initial, "a", "b"]));
  const beforeRegistrations = registrations;
  const writes: Uint8Array[] = [], stores = new Set<PagedStorage>();
  const append = PagedStorage.prototype.append;
  t.mock.method(PagedStorage.prototype, "append", function (this: PagedStorage, bytes: Uint8Array) {
    stores.add(this); writes.push(bytes.slice());
    return append.call(this, bytes);
  });
  const compilation = t.mock.method(GlobText.prototype, "at");
  const closed = t.mock.method(IndexedDocument.prototype, "close");
  const encode = TextEncoder.prototype.encode;
  const encoding = t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, text: string) {
    assert.ok(text.length <= 4096, "never encode the whole oversized pattern");
    return encode.call(this, text);
  });
  try {
    await assert.rejects(exclusions.load(flags(["-x", pattern, "a", "b"])), error => {
      assert.ok(error instanceof ToolError);
      assert.equal(error.message, `exclusion pattern ${count ? "count" : "byte"} limit exceeded`);
      return true;
    });
    assert.deepEqual(Buffer.concat(writes), Buffer.from(admitted), "only admitted payload is stored; no rejected line index or compiled data");
    assert.equal(compilation.mock.callCount(), 0, "rejected pattern is never compiled");
    assert.equal(closed.mock.callCount(), count ? 0 : 1, "byte rejection closes its document; count rejection creates none");
    if (count) {
      assert.equal(registrations, beforeRegistrations, "count admission precedes document creation");
      assert.equal(encoding.mock.callCount(), 0);
    }
  } finally { await exclusions.close(); }
  assert.equal(reserved, 0, "all scratch and storage reservations are released");
  for (const store of stores) assert.equal(Reflect.get(store, "pages").size, 0);
});

for (const pattern of ["é", "😀", "x".repeat(4095) + "😀", "x".repeat(4095) + "\ud800z", "\udc00"]) {
  test(`CLI exclusion accepts exact UTF-8 byte allowance: ${JSON.stringify(pattern.slice(-4))}`, async () => {
    const fs = await filesystem();
    const context: CommandContext = {
      command: "diff", args: [], fs, cwd: "/work", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} },
    };
    const budget = new Budget(context, { maxExcludePatternBytes: Buffer.byteLength(pattern), maxExcludePatterns: 1 });
    const exclusions = new StoredExclusions(budget);
    try {
      await exclusions.load(flags(["-x", pattern, "a", "b"]));
      assert.equal(await exclusions.matches(pattern), true);
      assert.equal(await exclusions.matches(pattern + "z"), false);
    } finally { await exclusions.close(); await budget.close(); await fs.destroy(); }
  });
}

test("diff reports CLI exclusion admission failures without output", async () => {
  for (const [args, options, diagnostic] of [
    [["-x", "x".repeat(64)], { maxExcludePatternBytes: 1 }, "byte"],
    [["-x", "a", "-x", "b"], { maxExcludePatterns: 1 }, "count"],
  ] as const) {
    const result = await run("diff", [...args, "a", "b"], { files: { a: "old", b: "new" }, options });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `diff: exclusion pattern ${diagnostic} limit exceeded\n`);
    await result.fs.destroy();
  }
});
