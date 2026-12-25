import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 1, 100000]) {
  test(`native pushd entry quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true, cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxDirectoryStackEntries: maximum },
      env: { LC_ALL: "C", PATH: "", OLDPWD: "/before" },
      directories: ["/workspace/a"],
    });
    try {
      const result = await shell.exec("pushd /workspace/a", { signal: AbortSignal.timeout(2000) });
      assert.equal(shell._companion, null);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum === 0
        ? [1, "", "pushd: directory stack entry limit exceeded\n"]
        : [0, "/workspace/a /workspace\n", ""]);
      for (const command of ["pushd /workspace/a", "pushd -n /workspace/a", "pushd -- /workspace/a"]) {
        const state = await shell.exec(`${command}; printf '%s:%s\\n' "$PWD" "$OLDPWD"; pwd; dirs`,
          { limits: { maxDirectoryStackEntries: 0 } });
        assert.equal(state.stdout, "/workspace:/before\n/workspace\n/workspace\n");
        assert.match(state.stderr, /directory stack entry limit exceeded/);
      }
    } finally { await shell.dispose(); }
  });
}

test("native pushd counts saved directories and reuses entries freed by popd or dirs -c", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", limits: { maxDirectoryStackEntries: 1 },
    env: { LC_ALL: "C", PATH: "" }, directories: ["/workspace/a", "/workspace/b"],
  });
  try {
    const full = await shell.exec("pushd /workspace/a; pushd /workspace/b; pwd; dirs");
    assert.equal(full.stdout, "/workspace/a /workspace\n/workspace/a\n/workspace/a /workspace\n");
    assert.match(full.stderr, /directory stack entry limit exceeded/);
    for (const command of ["pushd", "pushd +1", "pushd -n +1", "popd", "popd -n", "dirs -c"]) {
      const result = await shell.exec(`pushd /workspace/a >/dev/null; ${command}`);
      assert.equal(result.exitCode, 0, command);
      assert.equal(result.stderr, "", command);
    }
    for (const clear of ["popd", "dirs -c"]) {
      const result = await shell.exec(`pushd /workspace/a >/dev/null; ${clear} >/dev/null; pushd /workspace/b`);
      assert.equal(result.exitCode, 0, clear);
      assert.equal(result.stderr, "", clear);
      assert.equal(result.stdout, `/workspace/b ${clear === "popd" ? "/workspace" : "/workspace/a"}\n`);
    }
  } finally { await shell.dispose(); }
});

test("native directory entry limits honor execution overrides and independent quotas", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", limits: { maxDirectoryStackEntries: 0 },
    env: { LC_ALL: "C", PATH: "" }, directories: ["/workspace/a"],
  });
  try {
    const allowed = await shell.exec("pushd /workspace/a", { limits: { maxDirectoryStackEntries: 1 } });
    assert.deepEqual([allowed.exitCode, allowed.stdout, allowed.stderr], [0, "/workspace/a /workspace\n", ""]);
    assert.equal((await shell.exec("pushd /workspace/a")).exitCode, 1);
    const display = await shell.exec("pushd /workspace/a",
      { limits: { maxDirectoryStackEntries: 100000, maxDirectoryStackOutputBytes: 0 } });
    assert.deepEqual([display.exitCode, display.stdout, display.stderr], [1, "", "pushd: display byte limit exceeded\n"]);
    await assert.rejects(shell.exec("pushd /workspace/a",
      { limits: { maxDirectoryStackEntries: 100000, maxCommands: 0 } }),
      { name: "ShellLimitError", limit: "maxCommands" });
    assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
  } finally { await shell.dispose(); }
});
