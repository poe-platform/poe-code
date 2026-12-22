import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile} from "@poe-code/safe-fs/runtime-core";
import {RustWasmBash} from "./index.js";

test("native apply_patch retries trailing empty context without a TypeScript bridge", async () => {
  for (const [input, body, expected] of [
    ["a\nb\n", "@@\n-b\n+B\n ", "a\nB\n"],
    ["a\nb\n", "@@\n-b\n+B\n \n*** End of File", "a\nB\n"],
    ["a\nb\n\n", "@@\n-b\n+B\n ", "a\nB\n\n"],
    ["a\nb\n", "@@\n-b\n-\n+B", "a\nB\n"],
    ["a\nb\n", "@@\n-b\n \n+B", "a\n\nB\n"],
    ["", "@@\n \n+B", "\nB\n"],
    ["a\nb\n", "@@\n-a\n \n+A\n@@\n-b\n+B", "\nA\nB\n"],
  ]) {
    const patch = `*** Begin Patch\n*** Update File: /input\n${body}\n*** End Patch\n`;
    const bash = new RustWasmBash({forceNative: true, files: {"/input": input, "/patch": patch}});
    try {
      const result = await bash.exec("apply_patch < /patch");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "Success. Updated the following files:\nM /input\n");
      assert.equal(result.stderr, "");
      assert.equal(bash._companion, null);
      assert.equal(Buffer.from(await readFuseFile(bash.fs, "/input")).toString(), expected);
    } finally { await bash.dispose(); }
  }
});

test("native apply_patch failed retry leaves prior targets unpublished", async () => {
  const patch = "*** Begin Patch\n*** Update File: /first\n@@\n-old\n+new\n \n*** Update File: /second\n@@\n-old\n+new\n \n*** End Patch\n";
  const bash = new RustWasmBash({forceNative: true, files: {"/first": "old\n", "/second": "other\n", "/patch": patch}});
  try {
    const result = await bash.exec("apply_patch < /patch");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "apply_patch: expected context not found: /second\n");
    assert.equal(bash._companion, null);
    assert.equal(Buffer.from(await readFuseFile(bash.fs, "/first")).toString(), "old\n");
    assert.equal(Buffer.from(await readFuseFile(bash.fs, "/second")).toString(), "other\n");
  } finally { await bash.dispose(); }
});
