import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "safe-bash-contracts";
import { createTreeCommand, type TreeCommandsOptions } from "./index.js";

async function run(fs: FuseFileSystem, args: readonly string[], options: TreeCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const result = await createTreeCommand(options).execute({ command: "tree", args, cwd: "/",
    env: { LC_ALL: "C", TZ: "UTC0" }, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { exitCode: result.exitCode, stdout, stderr };
}

test("tree invalid depths match recorded tree 2.2.1 status before filesystem I/O", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/r");
    for (const [name, content] of [["a", "a"], ["z", "zzzz"], ["m", "mm"]]) {
      await writeFuseFile(fs, `/r/${name}`, new TextEncoder().encode(content));
    }
    fs.lookup = async () => { assert.fail("invalid depth must not access the filesystem"); };
    for (const args of [
      ["-L", "0", "-J", "r"], ["-L0", "-J", "r"], ["-L", "-1", "r"],
      ["-L", "abc", "r"], ["-L", "", "r"], ["-L0", "-L1", "r"],
      ["-o", "listing", "-L0", "r"], ["-L0", "missing"],
    ]) {
      const result = await run(fs, args);
      assert.equal(result.exitCode, 1, args.join(" "));
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /-L must be between 1 and/);
    }
    assert.equal((await run(fs, ["-L3", "r"], { limits: { maxDepth: 2 } })).exitCode, 1);
    assert.equal((await run(fs, ["--unsupported", "r"])).exitCode, 2);
    assert.equal((await run(fs, ["-L"])).exitCode, 2);
  } finally { await fs.destroy(); }
});

test("tree preserves accepted depth boundaries and recorded neighboring output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/r/dir", { recursive: true });
    await writeFuseFile(fs, "/r/dir/file", new TextEncoder().encode("a"));
    for (const [args, stdout] of [
      [["-L1"], "r\n`-- dir\n\n2 directories, 0 files\n"],
      [["-L", "2"], "r\n`-- dir\n    `-- file\n\n2 directories, 1 file\n"],
    ] as const) {
      assert.deepEqual(await run(fs, [...args, "r"], { limits: { maxDepth: 2 } }),
        { exitCode: 0, stdout, stderr: "" });
    }
  } finally { await fs.destroy(); }
});
