import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { toByteSource } from "safe-bash-contracts";
import { createApplyPatchCommands } from "./index.js";
import { contents } from "./matcher.js";
import { parse } from "./parser.js";
import { settings } from "./options.js";
import { Work } from "./shared.js";
import { fixture, run } from "./helpers.test-support.js";

// Recorded Codex apply_patch behavior at c780fc5aa5358f44523dd1bad76a834718f46066.
// Insertion-only chunks append without advancing the context search cursor.
for (const [name, original, body, expected] of [
  ["unanchored", "first\nsecond\n", "@@\n+inserted", "first\nsecond\ninserted\n"],
  ["anchored", "first\nsecond\n", "@@ first\n+inserted", "first\nsecond\ninserted\n"],
  ["successive anchors", "first\nsecond\n", "@@ first\n+one\n@@ second\n+two", "first\nsecond\none\ntwo\n"],
  ["later replacement", "first\nsecond\n", "@@ first\n+inserted\n@@\n-second\n+changed", "first\nchanged\ninserted\n"],
  ["contextual insertion", "first\nsecond\n", "@@\n first\n+inserted", "first\ninserted\nsecond\n"],
  ["explicit EOF", "first\nsecond\n", "@@ first\n+inserted\n*** End of File", "first\nsecond\ninserted\n"],
  ["empty file", "", "@@\n+inserted", "inserted\n"],
  ["CRLF without final newline", "first\r\nsecond", "@@\n+inserted", "first\r\nsecond\r\ninserted"],
] as const) for (const mode of ["buffered", "command"] as const) {
  test(`${mode} insertion-only compatibility: ${name}`, async () => {
    const fs = await fixture({ "file.txt": original });
    const patch = `*** Begin Patch\n*** Update File: file.txt\n${body}\n*** End Patch\n`;
    if (mode === "command") {
      const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin: patch });
      assert.deepEqual(result, { exitCode: 0, stdout: "Success. Updated the following files:\nM file.txt\n", stderr: "" });
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file.txt")), expected);
    } else {
      const work = new Work({ command: "apply_patch", args: [], cwd: "/work", env: {}, fs,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal }, settings({}));
      try {
        const [file] = await parse(patch, work);
        assert.equal(new TextDecoder().decode(await contents(file!, new TextEncoder().encode(original), work)), expected);
      } finally { work.close(); }
    }
  });
}

test("insertion-only hunks still require their anchor and leave the target unchanged on failure", async () => {
  const fs = await fixture({ "file.txt": "first\nsecond\n" });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: "*** Begin Patch\n*** Update File: file.txt\n@@ missing\n+inserted\n*** End Patch\n" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /context anchor not found: file.txt/);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file.txt")), "first\nsecond\n");
});

test("insertion-only replay releases spilled metadata", async t => {
  const fs = await fixture({ "file.txt": "first\nsecond\n" });
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", function(this: PagedStorage, ...args: Parameters<typeof write>) {
    if (!Reflect.get(this, "cache")) Reflect.set(this, "maxPages", 1);
    return write.apply(this, args);
  });
  const open = t.mock.method(fs as Required<typeof fs>, "createAnonymous");
  const release = t.mock.method(fs, "release");
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(),
    stdin: "*** Begin Patch\n*** Update File: file.txt\n" + "@@\n+inserted\n".repeat(512) + "@@\n-second\n+changed\n*** End Patch\n" });
  assert.deepEqual(result, { exitCode: 0, stdout: "Success. Updated the following files:\nM file.txt\n", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file.txt")), "first\nchanged\n" + "inserted\n".repeat(512));
  assert.ok(open.mock.callCount() > 0, "metadata must spill during this test");
  for (const call of open.mock.calls) {
    const entry = await call.result;
    assert.ok(entry);
    assert.ok(release.mock.calls.some(closed => closed.arguments[1] === entry.fh));
  }
});
