import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 1, 100000]) {
  test(`Rust-WASM PATH component quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true, cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxPathComponents: maximum },
      env: { LC_ALL: "C", PATH: "/workspace/bin" },
      directories: ["/workspace/bin"],
      files: { "/workspace/bin/runner": { content: "#!/bin/sh\nprintf hello\n", mode: 0o755 } },
    });
    try {
      const run = shell.exec("runner", { signal: AbortSignal.timeout(2000) });
      if (maximum === 0) {
        await assert.rejects(run, { name: "ShellLimitError", limit: "maxPathComponents" });
      } else {
        const result = await run;
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "hello", ""]);
      }
      assert.equal(shell._companion, null);
      assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
    } finally { await shell.dispose(); }
  });
}

test("Rust-WASM bounds each PATH search before execution and preserves independent quotas", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", limits: { maxPathComponents: 1 },
    env: { PATH: "/missing:/workspace/bin" }, directories: ["/workspace/bin"],
    files: { "/workspace/bin/runner": { content: "#!/bin/sh\nprintf ran > /effect\nprintf hello\n", mode: 0o755 } },
  });
  try {
    await assert.rejects(shell.exec("runner; printf after > /after"), { limit: "maxPathComponents" });
    assert.equal((await shell.exec("test -e /effect")).exitCode, 1);
    assert.equal((await shell.exec("test -e /after")).exitCode, 1);
    const result = await shell.exec("set +h; runner; runner", { limits: { maxPathComponents: 2 } });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "hellohello", ""]);
    await assert.rejects(shell.exec("runner"), { limit: "maxPathComponents" });
    await assert.rejects(shell.exec("runner", { limits: { maxPathComponents: 100000, maxCommands: 0 } }),
      { limit: "maxCommands" });
    await assert.rejects(shell.exec("runner", { limits: { maxPathComponents: 100000, maxFileSystemOperations: 0 } }),
      { limit: "maxFileSystemOperations" });
    assert.equal((await shell.exec("/workspace/bin/runner", { limits: { maxPathComponents: 0 } })).stdout, "hello");
  } finally { await shell.dispose(); }
});

for (const path of ["", ":/missing", "/workspace/bin:/missing", "/workspace/bin:"]) {
  test(`Rust-WASM counts only consulted PATH directories, including empty entries: ${path}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true, cwd: "/workspace/bin", env: { PATH: path },
      files: { "/workspace/bin/runner": { content: "#!/bin/sh\nprintf hello\n", mode: 0o755 } },
    });
    try {
      await assert.rejects(shell.exec("runner", { limits: { maxPathComponents: 0 } }), { limit: "maxPathComponents" });
      assert.equal((await shell.exec("runner", { limits: { maxPathComponents: 1 } })).stdout, "hello");
    } finally { await shell.dispose(); }
  });
}

for (const command of ["command -v runner", "type -P runner", "hash runner"]) {
  test(`Rust-WASM applies the PATH quota to ${command}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true, env: { PATH: "/workspace/bin" },
      files: { "/workspace/bin/runner": { content: "#!/bin/sh\nprintf hello\n", mode: 0o755 } },
    });
    try {
      await assert.rejects(shell.exec(command, { limits: { maxPathComponents: 0 } }), { limit: "maxPathComponents" });
      assert.equal((await shell.exec(command, { limits: { maxPathComponents: 1 } })).exitCode, 0);
    } finally { await shell.dispose(); }
  });
}
