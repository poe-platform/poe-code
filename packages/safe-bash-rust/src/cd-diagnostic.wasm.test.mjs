import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

const diagnostic = "cd: /missing/long-path: No such file or directory";
for (const [maximum, body] of [
  [undefined, diagnostic],
  [5, " [tru"],
  [100000, diagnostic],
  [0, ""],
  [diagnostic.length, diagnostic],
  [diagnostic.length - 1, "cd: /missing/long-path: No such file [truncated]"],
]) {
  test(`native cd diagnostic byte quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true,
      cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxDirectoryDiagnosticBytes: maximum },
      env: { LC_ALL: "C", PATH: "" },
    });
    try {
      const result = await shell.exec("cd /missing/long-path", { signal: AbortSignal.timeout(2000) });
      assert.equal(shell._companion, null);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", `shell: line 1: ${body}\n`]);
      const changed = await shell.exec("cd /; pwd");
      assert.deepEqual([changed.exitCode, changed.stdout, changed.stderr], [0, "/\n", ""]);
      const followup = await shell.exec("pwd; printf unchanged");
      assert.deepEqual([followup.exitCode, followup.stdout, followup.stderr], [0, "/workspace\nunchanged", ""]);
    } finally { await shell.dispose(); }
  });
}

test("native cd diagnostics preserve UTF-8 and per-execution limit isolation", async () => {
  const shell = await createRustWasmBash({ forceNative: true, limits: { maxDirectoryDiagnosticBytes: 5 } });
  try {
    for (const [maximum, body] of [
      [18, "cd: / [truncated]"],
      [19, "cd: /é [truncated]"],
      [100000, "cd: /éé/missing: No such file or directory"],
      [5, " [tru"],
    ]) {
      const result = await shell.exec("cd /éé/missing", { limits: { maxDirectoryDiagnosticBytes: maximum } });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", `shell: line 1: ${body}\n`]);
      assert.ok(Buffer.byteLength(body) <= maximum);
    }
    assert.equal((await shell.exec("cd /missing/long-path")).stderr, "shell: line 1:  [tru\n");
    await assert.rejects(shell.exec("printf abcdef", { limits: { maxOutputBytes: 3 } }), /maxOutputBytes/);
  } finally { await shell.dispose(); }
});
