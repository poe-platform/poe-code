import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile} from "@poe-code/safe-fs/runtime-core";
import {RustWasmBash} from "./index.js";

test("native apply_patch preserves mixed separators and terminates the retained Wasm tail", async () => {
  const bash = new RustWasmBash({forceNative: true, files: {"/input": "a\rold\r\ntail\nlast"}});
  try {
    const result = await bash.exec("apply_patch", {
      stdin: "*** Begin Patch\n*** Update File: /input\n@@\n-old\n+new\n*** End Patch\n",
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Success. Updated the following files:\nM /input\n");
    assert.equal(result.stderr, "");
    assert.equal(bash._companion, null);
    assert.equal(Buffer.from(await readFuseFile(bash.fs, "/input")).toString(), "a\rnew\rtail\nlast\r");
  } finally { await bash.dispose(); }
});

test("native apply_patch counts the final separator before Wasm publication", async () => {
  const bash = new RustWasmBash({forceNative: true, files: {"/input": "old"},
    memoryFsOptions: {maxFileBytes: 3}});
  try {
    const result = await bash.exec("apply_patch", {
      stdin: "*** Begin Patch\n*** Update File: /input\n@@\n-old\n+new\n*** End Patch\n",
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("file too large"), result.stderr);
    assert.equal(bash._companion, null);
    assert.equal(Buffer.from(await readFuseFile(bash.fs, "/input")).toString(), "old");
  } finally { await bash.dispose(); }
});
