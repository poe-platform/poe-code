import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
import { createTreeCommand, evalSyncTree, type SyncTreeVfsNode } from "./index.js";

const names = ["a.txt", "b.txt", "c.txt", "*.txt"];
const root: SyncTreeVfsNode = {
  type: "directory", size: 0,
  children: names.map(name => ({ name, type: "file", size: 0 })),
};

for (const [pattern, included] of [
  ["[ab].txt", ["a.txt", "b.txt"]],
  ["[a-b].txt", ["a.txt", "b.txt"]],
  ["[^ab].txt", ["*.txt", "c.txt"]],
  ["\\*.txt", ["*.txt"]],
] as const) {
  for (const flag of ["-P", "-I"]) test(`tree defers ${flag} ${pattern} to its glob evaluator`, async () => {
    const args = ["-i", "--noreport", flag, pattern];
    let inspections = 0;
    assert.equal(syncCommandEvaluators.evalSyncTree, evalSyncTree);
    assert.equal(evalSyncTree(args, "/", () => { inspections++; return root; }), undefined);
    assert.equal(inspections, 0);
    const fs = createMemoryFuseFileSystem();
    for (const name of names) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    let stdout = "", stderr = "";
    const result = await createTreeCommand().execute({
      command: "tree", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    const selected = names.filter(name => included.some(value => value === name) === (flag === "-P")).sort();
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    assert.equal(stdout, [".", ...selected, ""].join("\n"));
  });
}

test("tree keeps simple wildcard patterns on the synchronous path", () => {
  assert.equal(evalSyncTree(["-i", "--noreport", "-P", "?.txt", "-I", "c*"], "/", () => root),
    ".\n*.txt\na.txt\nb.txt\n");
});
