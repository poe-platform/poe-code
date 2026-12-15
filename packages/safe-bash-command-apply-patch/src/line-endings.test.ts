import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createApplyPatchCommands } from "./index.js";
import { contents } from "./matcher.js";
import { parse } from "./parser.js";
import { settings } from "./options.js";
import { Work } from "./shared.js";
import { fixture, run } from "./helpers.test-support.js";

// Recorded contract: openai/codex c780fc5aa5358f44523dd1bad76a834718f46066,
// codex-rs/apply-patch/src/text_file.rs: SourceFile::parse/apply_replacements.
for (const [name, original, body, expected] of [
  ["bare CR", "first\rold\rtail\r", "-old\n+new", "first\rnew\rtail\r"],
  ["unterminated CR tail", "old\rtail", "-old\n+new", "new\rtail\r"],
  ["unterminated replacement", "old", "-old\n+new", "new\n"],
  ["unterminated retained tail", "old\r\ntail", "-old\n+new", "new\r\ntail\r\n"],
  ["unterminated context", "old\ntail", "-old\n+new\n tail", "new\ntail\n"],
  ["mixed endings", "first\rold\r\ntail\nlast", " first\n-old\n+new\n tail", "first\rnew\rtail\nlast\r"],
  ["LF neighbor", "first\nold\ntail\n", "-old\n+new", "first\nnew\ntail\n"],
  ["CRLF neighbor", "first\r\nold\r\ntail\r\n", "-old\n+new", "first\r\nnew\r\ntail\r\n"],
  ["remove last line", "old", "-old", ""],
  ["retain blank CR line", "old\r\r", "-old\n+new", "new\r\r"],
] as const) {
  const patch = `*** Begin Patch\n*** Update File: file.txt\n@@\n${body}\n*** End Patch\n`;
  test(`apply_patch line endings: ${name}`, async () => {
    const fs = await fixture({ "file.txt": original });
    const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin: patch });
    assert.deepEqual(result, { exitCode: 0, stdout: "Success. Updated the following files:\nM file.txt\n", stderr: "" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file.txt")), expected);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["file.txt"]);
  });
  test(`buffered matcher line endings: ${name}`, async () => {
    const work = new Work({ command: "apply_patch", args: [], cwd: "/work", env: {}, fs: await fixture(),
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal }, settings({}));
    try {
      const [file] = await parse(patch, work);
      assert.equal(new TextDecoder().decode(await contents(file!, new TextEncoder().encode(original), work)), expected);
    } finally { work.close(); }
  });
}

for (const limit of ["maxStagedBytes", "maxFileBytes"] as const) test(`final newline counts towards ${limit} before publication`, async () => {
  const fs = await fixture({ "file.txt": "old" });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands({ limits: { [limit]: 3 } }),
    stdin: "*** Begin Patch\n*** Update File: file.txt\n@@\n-old\n+new\n*** End Patch\n" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(limit));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file.txt")), "old");
});

test("CR-separated lines count towards maxLines before publication", async () => {
  const fs = await fixture({ "file.txt": "first\rold\rtail\r" });
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands({ limits: { maxLines: 2 } }),
    stdin: "*** Begin Patch\n*** Update File: file.txt\n@@\n-old\n+new\n*** End Patch\n" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /maxLines/);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file.txt")), "first\rold\rtail\r");
});
