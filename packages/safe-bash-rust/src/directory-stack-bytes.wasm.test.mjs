import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 1, 9, 10, 100000]) {
  test(`native pushd retained byte quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true,
      cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxDirectoryStackBytes: maximum },
      env: { LC_ALL: "C", PATH: "", OLDPWD: "/before" },
      directories: ["/workspace/a"],
    });
    try {
      const result = await shell.exec("pushd /workspace/a", { signal: AbortSignal.timeout(2000) });
      assert.equal(shell._companion, null);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum < 10
        ? [1, "", "pushd: directory stack byte limit exceeded\n"]
        : [0, "/workspace/a /workspace\n", ""]);
      const state = await shell.exec('pushd /workspace/a >/dev/null; printf "%s\\n" "$?" "$PWD" "$OLDPWD"; dirs -l');
      assert.equal(state.stdout, maximum < 10
        ? "1\n/workspace\n/before\n/workspace\n"
        : "0\n/workspace/a\n/workspace\n/workspace/a /workspace\n");
    } finally { await shell.dispose(); }
  });
}

test("native pushd counts retained UTF-8 paths, including rotations and swaps", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", env: { LC_ALL: "C", PATH: "" }, directories: ["/é"],
  });
  try {
    const exact = await shell.exec("pushd -n /é", { limits: { maxDirectoryStackBytes: 3 } });
    assert.deepEqual([exact.exitCode, exact.stdout, exact.stderr], [0, "/workspace /é\n", ""]);
    const short = await shell.exec("pushd -n /é; dirs -l", { limits: { maxDirectoryStackBytes: 2 } });
    assert.equal(short.stdout, "/workspace\n");
    assert.equal(short.stderr, "pushd: directory stack byte limit exceeded\n");
    for (const command of ["pushd", "pushd +1", "pushd -n +1"]) {
      for (const maximum of [9, 10]) {
        const result = await shell.exec(`pushd -n /é >/dev/null; ${command} >/dev/null; printf '%s\\n' "$?" "$PWD"; dirs -l`,
          { limits: { maxDirectoryStackBytes: maximum } });
        assert.equal(result.stdout, maximum < 10
          ? "1\n/workspace\n/workspace /é\n"
          : command.includes("-n") ? "0\n/workspace\n/workspace /workspace\n" : "0\n/é\n/é /workspace\n", command);
        assert.equal(result.stderr, maximum < 10 ? "pushd: directory stack byte limit exceeded\n" : "", command);
      }
    }
  } finally { await shell.dispose(); }
});

test("native directory stack bytes measure retained state and release popped or cleared paths", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", limits: { maxDirectoryStackBytes: 3 }, env: { LC_ALL: "C", PATH: "" },
  });
  try {
    const full = await shell.exec("pushd -n /a >/dev/null; pushd -n /b; dirs -l");
    assert.equal(full.stdout, "/workspace /a\n");
    assert.equal(full.stderr, "pushd: directory stack byte limit exceeded\n");
    const exact = await shell.exec("pushd -n /a >/dev/null; pushd -n /b", { limits: { maxDirectoryStackBytes: 4 } });
    assert.deepEqual([exact.exitCode, exact.stdout, exact.stderr], [0, "/workspace /b /a\n", ""]);
    for (const release of ["popd -n", "dirs -c"]) {
      const result = await shell.exec(`pushd -n /é >/dev/null; ${release} >/dev/null; pushd -n /é`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "/workspace /é\n", ""]);
    }
    const empty = await shell.exec("dirs; dirs -c", { limits: { maxDirectoryStackBytes: 0 } });
    assert.deepEqual([empty.exitCode, empty.stdout, empty.stderr], [0, "/workspace\n", ""]);
    const override = await shell.exec("pushd -n /other", { limits: { maxDirectoryStackBytes: 100000 } });
    assert.equal(override.exitCode, 0);
    assert.equal((await shell.exec("pushd -n /other")).exitCode, 1);
    await assert.rejects(shell.exec("pushd -n /other", { limits: { maxDirectoryStackBytes: 100000, maxCommands: 0 } }),
      { name: "ShellLimitError", limit: "maxCommands" });
    const display = await shell.exec("pushd -n /a", { limits: { maxDirectoryStackOutputBytes: 1 } });
    assert.deepEqual([display.exitCode, display.stdout, display.stderr], [1, "", "pushd: display byte limit exceeded\n"]);
    assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
  } finally { await shell.dispose(); }
});
