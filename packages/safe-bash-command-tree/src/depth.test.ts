import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "safe-bash-contracts";
import { createTreeCommand, evalSyncTree } from "./index.js";

async function run(fs: FuseFileSystem, args: readonly string[]) {
  let stdout = "", stderr = "";
  const result = await createTreeCommand({ limits: { maxDepth: 2 } }).execute({
    command: "tree", args, cwd: "/", env: { LC_ALL: "C", TZ: "UTC0" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

test("tree accepts a separated positive-signed depth", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/r");
  for (const [name, content] of [["a", "a"], ["z", "zzzz"], ["m", "mm"]] as const) {
    await writeFuseFile(fs, `/r/${name}`, Buffer.from(content));
  }
  // Recorded tree 2.2.1 sorting-47 output, compared as JSON to ignore formatting.
  const expected = [
    { type: "directory", name: "r", contents: [
      { type: "file", name: "a" }, { type: "file", name: "m" }, { type: "file", name: "z" },
    ] },
    { type: "report", directories: 1, files: 3 },
  ];
  for (const depth of [["-L", "+1"], ["-L", "1"], ["-L1"], ["-L", "+2"], ["-L2"]]) {
    const args = [...depth, "-J", "r"];
    const result = await run(fs, args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
    const sync = evalSyncTree(args, "/", () => ({ type: "directory", size: 0, children: [
      { name: "a", type: "file", size: 1 }, { name: "z", type: "file", size: 4 }, { name: "m", type: "file", size: 2 },
    ] }));
    assert.notEqual(sync, undefined);
    assert.deepEqual(JSON.parse(sync!), expected);
  }
});

test("tree applies a separated positive-signed depth to nested directories", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/r/sub", { recursive: true });
  await writeFuseFile(fs, "/r/sub/leaf", Buffer.from("a"));
  assert.deepEqual(await run(fs, ["-L", "+1", "-i", "--noreport", "r"]),
    { exitCode: 0, stdout: "r\nsub\n", stderr: "" });
  assert.deepEqual(await run(fs, ["-L", "+2", "-i", "--noreport", "r"]),
    { exitCode: 0, stdout: "r\nsub\nleaf\n", stderr: "" });
});

test("tree rejects attached positive signs, invalid depths and depths above its limit", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // tree 2.2.1 refuses attached -L+2; bounded safe-integer checks remain in force.
  for (const depth of [["-L+2"], ["-L", "+0"], ["-L", "0"], ["-L", "-1"],
    ["-L", "+"], ["-L", "+1.5"], ["-L", "+3"], ["-L", "+9007199254740992"]]) {
    assert.deepEqual(await run(fs, [...depth, "-J", "r"]),
      { exitCode: 2, stdout: "", stderr: "tree: -L must be between 1 and 2\n" });
  }
  assert.equal(evalSyncTree(["-L+2", "r"], "/", () => {
    assert.fail("rejected depth must not inspect the filesystem");
  }), undefined);
});
