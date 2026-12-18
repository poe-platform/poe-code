import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { standardCommands } from "../../src/commands/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

for (const [label, command, local, stdout, exitCode] of [
  ["relative PATH and non-executable script", "PATH=..:/bin bash runner value", false, "from_path:runner:../runner:value\n", 0],
  ["absolute PATH", "PATH=/work:/bin bash runner value", false, "from_path:runner:/work/runner:value\n", 0],
  ["current directory first", "PATH=..:/bin bash runner value", true, "from_cwd\n", 0],
  ["explicit relative operand", "PATH=..:/bin bash ./runner value", false, "", 127],
  ["missing script", "PATH=/missing:/bin bash runner value", false, "", 127],
  ["directory candidate before script", "PATH=/blocked:..:/bin bash runner value", false, "from_path:runner:../runner:value\n", 0],
] as const) {
  test(`bash script lookup: ${label}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/sub", { recursive: true });
    await mkdirFusePath(fs, "/blocked/runner", { recursive: true });
    await writeFuseFile(fs, "/work/runner", new TextEncoder().encode('printf "from_path:%s:%s:%s\\n" "$0" "${BASH_SOURCE[0]}" "$1"'), { mode: 0o644 });
    if (local) await writeFuseFile(fs, "/work/sub/runner", new TextEncoder().encode("echo from_cwd"));
    const shell = new Shell({ fs, cwd: "/work", env: { PATH: "/bin:/usr/bin" } }).use(standardCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`cd sub; ${command}`, { stdin: "" });
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, stdout);
    if (exitCode === 0) assert.equal(result.stderr, "");
    else assert.ok(result.stderr.includes("runner: No such file or directory"));
  });
}

test("bash script lookup preserves PATH search limits", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), limits: { maxPathComponents: 1 } }).use(standardCommands());
  t.after(() => shell.dispose());
  await assert.rejects(shell.exec("PATH=/missing:/also-missing bash runner"),
    error => error instanceof ShellLimitError && error.limit === "maxPathComponents");
});
