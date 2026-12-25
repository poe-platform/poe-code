import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 3, 100000]) {
  test(`native cd path byte quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true,
      cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxCdPathBytes: maximum },
      env: { LC_ALL: "C", PATH: "", OLDPWD: "/previous" },
      directories: ["/workspace/a"],
    });
    try {
      const result = await shell.exec("cd /workspace/a", { signal: AbortSignal.timeout(2000) });
      assert.equal(shell._companion, null);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum === 3
        ? [1, "", "shell: line 1: cd: path byte limit exceeded\n"]
        : [0, "", ""]);
      const state = await shell.exec('cd /workspace/a; pwd; printf "%s\\n" "$PWD" "$OLDPWD"');
      assert.equal(state.stdout, maximum === 3
        ? "/workspace\n/workspace\n/previous\n"
        : "/workspace/a\n/workspace/a\n/workspace\n");
      const recovery = await shell.exec("cd /; pwd");
      assert.deepEqual([recovery.exitCode, recovery.stdout, recovery.stderr], [0, "/\n", ""]);
    } finally { await shell.dispose(); }
  });
}

test("native cd path quota counts UTF-8 bytes and isolates execution limits", async () => {
  const shell = await createRustWasmBash({
    forceNative: true,
    limits: { maxCdPathBytes: 3 },
    directories: ["/éé"],
    env: { HOME: "/éé", OLDPWD: "/éé" },
  });
  try {
    for (const command of ["cd /éé", "cd -P /éé", "cd -- /éé", "cd", "cd -"]) {
      for (const maximum of [4, 5, 100000, 0]) {
        const result = await shell.exec(command, { limits: { maxCdPathBytes: maximum } });
        assert.equal(result.exitCode, maximum < 5 ? 1 : 0, `${command}: ${maximum}`);
        assert.equal(result.stderr, maximum < 5 ? "shell: line 1: cd: path byte limit exceeded\n" : "");
      }
    }
    assert.equal((await shell.exec("cd /éé")).exitCode, 1);
    await assert.rejects(shell.exec("printf abcdef", {
      limits: { maxCdPathBytes: 100000, maxOutputBytes: 3 },
    }), /maxOutputBytes/);
  } finally { await shell.dispose(); }
});
