import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 1, 100000]) {
  test(`native cd probe quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true, cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxCdProbes: maximum },
      env: { LC_ALL: "C", PATH: "", OLDPWD: "/before" },
      directories: ["/workspace/a"],
    });
    try {
      const result = await shell.exec("cd /workspace/a", { signal: AbortSignal.timeout(2000) });
      assert.equal(shell._companion, null);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum === 0
        ? [1, "", "shell: line 1: cd: probe limit exceeded\n"] : [0, "", ""]);
      const state = await shell.exec('cd /workspace/a; printf "%s:%s\\n" "$PWD" "$OLDPWD"; pwd');
      assert.equal(state.stdout, maximum === 0
        ? "/workspace:/before\n/workspace\n" : "/workspace/a:/workspace\n/workspace/a\n");
    } finally { await shell.dispose(); }
  });
}

test("native cd probe quotas count candidates and stop retries before changing cwd", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", directories: ["/workspace/a"],
    env: { LC_ALL: "C", PATH: "", OLDPWD: "/before" },
  });
  try {
    for (const [command, needed] of [
      ["cd -P /workspace/a", 1],
      ["cd a/../a", 1],
      ["CDPATH=/missing:/workspace cd a", 2],
      ["CDPATH=/missing cd a", 2],
      ["shopt -s cdable_vars; dest=/workspace/a; cd dest", 2],
    ]) {
      const baseline = await shell.exec(`${command}; pwd`);
      assert.equal(baseline.stderr, "");
      assert.ok(baseline.stdout.endsWith("/workspace/a\n"));
      const limited = await shell.exec(`${command}; printf "%s:%s\\n" "$PWD" "$OLDPWD"; pwd`,
        { limits: { maxCdProbes: needed - 1 } });
      assert.match(limited.stderr, /cd: probe limit exceeded/);
      assert.equal(limited.stdout, "/workspace:/before\n/workspace\n");
      assert.deepEqual(await shell.exec(`${command}; pwd`, { limits: { maxCdProbes: needed } }), baseline);
    }
    for (const command of ["cd /missing", "cd -P /missing", "cd /missing/../workspace/a"]) {
      const result = await shell.exec(command, { limits: { maxCdProbes: 0 } });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        [1, "", "shell: line 1: cd: probe limit exceeded\n"]);
    }
  } finally { await shell.dispose(); }
});

test("native cd probe quotas reset per cd and exec and preserve independent quotas", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", directories: ["/workspace/a"],
    limits: { maxCdProbes: 0 }, env: { LC_ALL: "C", PATH: "" },
  });
  try {
    const allowed = await shell.exec("cd a; cd ..; cd a; pwd", { limits: { maxCdProbes: 1 } });
    assert.deepEqual([allowed.exitCode, allowed.stdout, allowed.stderr], [0, "/workspace/a\n", ""]);
    assert.equal((await shell.exec("cd a")).exitCode, 1);
    for (const limits of [{ maxCdWork: 0 }, { maxCdPathBytes: 0 }]) {
      const result = await shell.exec("cd a", { limits: { maxCdProbes: 100000, ...limits } });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /cd: (?:helper work|path byte) limit exceeded/);
    }
    await assert.rejects(shell.exec("cd a", { limits: { maxCdProbes: 100000, maxCommands: 0 } }),
      { name: "ShellLimitError", limit: "maxCommands" });
    assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
  } finally { await shell.dispose(); }
});
