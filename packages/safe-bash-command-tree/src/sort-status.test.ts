import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "safe-bash-contracts";
import { createTreeCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: readonly string[]) {
  let stdout = "", stderr = "";
  const result = await createTreeCommand().execute({ command: "tree", args, cwd: "/",
    env: { LC_ALL: "C", TZ: "UTC0" }, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { exitCode: result.exitCode, stdout, stderr };
}

test("tree unknown sorts print the recorded tree 2.2.1 alternatives and status", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/r");
    for (const [name, content] of [["a", "a"], ["z", "zzzz"], ["m", "mm"]]) {
      await writeFuseFile(fs, `/r/${name}`, new TextEncoder().encode(content));
    }
    fs.lookup = async () => { assert.fail("invalid sort must not access the filesystem"); };
    for (const args of [
      ["--sort=unknown", "-J", "r"], ["--sort", "unknown", "r"],
      ["--sort=", "r"], ["--sort=NAME", "r"],
      ["--sort=unknown", "--sort=name", "r"],
      ["-o", "listing", "--sort=unknown", "r"],
    ]) {
      const result = await run(fs, args);
      assert.equal(result.stdout, "name,version,size,mtime,ctime,none\n", args.join(" "));
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /^tree: unsupported sort:/);
    }
    for (const [args, stderr] of [
      [["--sort"], "tree: --sort requires a value\n"],
      [["--unsupported", "r"], "tree: unsupported option: --unsupported\n"],
    ] as const) {
      assert.deepEqual(await run(fs, args), { exitCode: 2, stdout: "", stderr });
    }
  } finally { await fs.destroy(); }
});

test("tree accepted sort modes retain recorded neighboring output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/r");
    for (const [name, content] of [["a", "a"], ["z", "zzzz"], ["m", "mm"]]) {
      await writeFuseFile(fs, `/r/${name}`, new TextEncoder().encode(content));
    }
    for (const [mode, stdout] of [
      ["name", "r\na\nm\nz\n"], ["version", "r\na\nm\nz\n"],
      ["size", "r\nz\nm\na\n"],
    ] as const) {
      for (const args of [[`--sort=${mode}`], ["--sort", mode]]) {
        assert.deepEqual(await run(fs, [...args, "-i", "--noreport", "r"]),
          { exitCode: 0, stdout, stderr: "" });
      }
    }
  } finally { await fs.destroy(); }
});
