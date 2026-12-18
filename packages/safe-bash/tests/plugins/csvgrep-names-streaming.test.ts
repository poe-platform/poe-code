import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("published csvgrep names stop before oversized body fields through shell redirects", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvgrepCommands({ limits: {
    inputBytes: 64, decodedBytes: 4, cells: 1, fieldBytes: 2, outputBytes: 7,
    work: 100, retainedBytes: 2048
  } }));
  t.after(() => shell.dispose());
  const result = await shell.exec("csvgrep -n -z1 > /names", { stdin: "x\nlong\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/names"), new TextEncoder().encode("  1: x\n"));
});
