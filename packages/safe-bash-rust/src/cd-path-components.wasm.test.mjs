import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 1, 2, 100000]) {
  test(`native CDPATH component quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true,
      cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxCdPathComponents: maximum },
      env: { LC_ALL: "C", PATH: "", CDPATH: "/missing:/workspace", OLDPWD: "/before" },
      directories: ["/workspace/a"],
    });
    try {
      const limited = maximum === 0 || maximum === 1;
      const result = await shell.exec("cd a", { signal: AbortSignal.timeout(2000) });
      assert.equal(shell._companion, null);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], limited
        ? [1, "", "shell: line 1: cd: CDPATH component limit exceeded\n"]
        : [0, "/workspace/a\n", ""]);
      const state = await shell.exec('cd a; printf "%s:%s\\n" "$PWD" "$OLDPWD"; pwd');
      assert.equal(state.stdout, limited
        ? "/workspace:/before\n/workspace\n"
        : "/workspace/a\n/workspace/a:/workspace\n/workspace/a\n");
    } finally { await shell.dispose(); }
  });
}

test("native CDPATH checks the whole search path before lookup, including empty components", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", limits: { maxCdPathComponents: 1 },
    env: { LC_ALL: "C", PATH: "" }, directories: ["/workspace/a"],
  });
  try {
    for (const cdpath of ["/workspace:/missing", ":/missing", "/workspace:", ":"]) {
      const result = await shell.exec(`CDPATH=${cdpath}; cd a; pwd`);
      assert.equal(result.stdout, "/workspace\n");
      assert.match(result.stderr, /cd: CDPATH component limit exceeded/);
    }
    const exact = await shell.exec("CDPATH=/workspace; cd a; pwd");
    assert.deepEqual([exact.exitCode, exact.stdout, exact.stderr], [0, "/workspace/a\n/workspace/a\n", ""]);
  } finally { await shell.dispose(); }
});

test("native CDPATH component limits are per lookup and execution, independent of other quotas", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", limits: { maxCdPathComponents: 1 },
    env: { LC_ALL: "C", PATH: "", CDPATH: "/missing:/workspace" }, directories: ["/workspace/a"],
  });
  try {
    const allowed = await shell.exec("cd a; cd ..; cd a; pwd", { limits: { maxCdPathComponents: 2 } });
    assert.deepEqual([allowed.exitCode, allowed.stdout, allowed.stderr], [0, "/workspace/a\n/workspace/a\n/workspace/a\n", ""]);
    const restricted = await shell.exec("cd a");
    assert.equal(restricted.exitCode, 1);
    assert.match(restricted.stderr, /CDPATH component limit exceeded/);
    const workLimited = await shell.exec("cd a", { limits: { maxCdPathComponents: 100000, maxCdWork: 0 } });
    assert.equal(workLimited.exitCode, 1);
    assert.match(workLimited.stderr, /helper work limit exceeded/);
    await assert.rejects(shell.exec("cd a", { limits: { maxCdPathComponents: 100000, maxCommands: 0 } }),
      { name: "ShellLimitError", limit: "maxCommands" });
    for (const command of ["cd /workspace/a", "cd ./a", "cd .", "cd ..", "CDPATH= cd a"]) {
      const result = await shell.exec(command, { limits: { maxCdPathComponents: 0 } });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    }
    assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
  } finally { await shell.dispose(); }
});
