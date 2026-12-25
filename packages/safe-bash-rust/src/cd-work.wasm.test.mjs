import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 1, 100000]) {
  test(`native cd lookup work quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true,
      cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxCdWork: maximum },
      env: { LC_ALL: "C", PATH: "", OLDPWD: "/before" },
      directories: ["/workspace/a"],
    });
    try {
      const limited = maximum === 0 || maximum === 1;
      const result = await shell.exec("cd /workspace/a", { signal: AbortSignal.timeout(2000) });
      assert.equal(shell._companion, null);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr],
        limited ? [1, "", "shell: line 1: cd: helper work limit exceeded\n"] : [0, "", ""]);
      const state = await shell.exec('cd /workspace/a; printf "%s:%s\\n" "$PWD" "$OLDPWD"; pwd');
      assert.equal(state.stdout, limited ? "/workspace:/before\n/workspace\n" : "/workspace/a:/workspace\n/workspace/a\n");
    } finally { await shell.dispose(); }
  });
}

test("native cd work limits are per lookup and per execution, independent of other quotas", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", limits: { maxCdWork: 0 },
    directories: ["/workspace/a"], env: { LC_ALL: "C", PATH: "" },
  });
  try {
    const allowed = await shell.exec("cd a; cd ..; cd a; pwd", { limits: { maxCdWork: 100 } });
    assert.deepEqual([allowed.exitCode, allowed.stdout, allowed.stderr], [0, "/workspace/a\n", ""]);
    const restricted = await shell.exec("cd a");
    assert.equal(restricted.exitCode, 1);
    assert.match(restricted.stderr, /cd: helper work limit exceeded/);
    await assert.rejects(shell.exec("cd a", { limits: { maxCdWork: 100000, maxCommands: 0 } }),
      { name: "ShellLimitError", limit: "maxCommands" });
    assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
  } finally { await shell.dispose(); }
});

test("native cd charges CDPATH misses and physical and logical lookup work before changing cwd", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", env: { LC_ALL: "C", PATH: "", OLDPWD: "/before" },
    directories: ["/workspace/a"],
  });
  try {
    for (const [command, maximum] of [
      ["cd -P /workspace/a", 40],
      ["cd a/../a", 60],
      ["CDPATH=/missing:/workspace cd a", 80],
      ["CDPATH=a/..:/workspace cd a", 70],
      ["shopt -s cdable_vars; dest=/workspace/a; cd dest", 100],
    ]) {
      const baseline = await shell.exec(`${command}; pwd`);
      assert.equal(baseline.exitCode, 0);
      assert.equal(baseline.stderr, "");
      assert.ok(baseline.stdout.endsWith("/workspace/a\n"));
      const limited = await shell.exec(`${command}; printf "%s:%s\\n" "$PWD" "$OLDPWD"; pwd`,
        { limits: { maxCdWork: maximum } });
      assert.match(limited.stderr, /cd: helper work limit exceeded/);
      assert.equal(limited.stdout, "/workspace:/before\n/workspace\n");
      const generous = await shell.exec(`${command}; pwd`, { limits: { maxCdWork: 100000 } });
      assert.deepEqual(generous, baseline);
    }
  } finally { await shell.dispose(); }
});

test("native cd work quotas cover HOME and OLDPWD without changing cd output", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", directories: ["/workspace/a"],
    env: { HOME: "/workspace/a", OLDPWD: "/workspace/a", LC_ALL: "C", PATH: "" },
  });
  try {
    for (const command of ["cd", "cd -"]) {
      const limited = await shell.exec(`${command}; pwd`, { limits: { maxCdWork: 0 } });
      assert.equal(limited.stdout, "/workspace\n");
      assert.match(limited.stderr, /cd: helper work limit exceeded/);
      const allowed = await shell.exec(`${command}; pwd`, { limits: { maxCdWork: 100000 } });
      assert.deepEqual([allowed.exitCode, allowed.stdout, allowed.stderr],
        [0, command === "cd -" ? "/workspace/a\n/workspace/a\n" : "/workspace/a\n", ""]);
    }
    const roundtrip = await shell.exec("cd -; cd -; pwd");
    assert.deepEqual([roundtrip.exitCode, roundtrip.stdout, roundtrip.stderr],
      [0, "/workspace/a\n/workspace\n/workspace\n", ""]);
  } finally { await shell.dispose(); }
});
