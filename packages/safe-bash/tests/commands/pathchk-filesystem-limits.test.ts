import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { createPathchkCommand, evalSyncPathchk, pathchkCommands } from "../../src/commands/pathchk/index.js";

// A metadata-only fast path cannot establish the filesystem's path limits.
test("pathchk defers filesystem-dependent checks to the command", () => {
  assert.equal(evalSyncPathchk(["/abcd"], "/", () => "missing"), undefined);
  assert.equal(evalSyncPathchk(["-P", "/abcd"], "/", () => "missing"), undefined);
  assert.equal(evalSyncPathchk(["-p", "/abcd"]), "");
});

test("published pathchk adapter accepts long paths and retains filesystem limits", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [path, pathLimits, expected] of [
      ["/".repeat(4096), undefined, { exitCode: 0, stdout: "", stderr: "" }],
      ["/abcd", { maxPathBytes: 4 }, { exitCode: 1, stdout: "", stderr: "pathchk: '/abcd': File name too long\n" }],
    ] as const) {
      const output = { stdout: "", stderr: "" };
      const result = await createPathchkCommand().execute({
        command: "pathchk", args: [path], cwd: "/", env: {}, fs: { ...fs, pathLimits },
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({ ...result, ...output }, expected);
    }
  } finally { await fs.destroy(); }
});

test("pathchk shell substitutions retain configured filesystem limits", async t => {
  const fs = createMemoryFuseFileSystem({ maxPathBytes: 4 });
  const shell = new Shell({ fs }).use(pathchkCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("result=$(pathchk /abcd)");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "pathchk: '/abcd': File name too long\n");
});
