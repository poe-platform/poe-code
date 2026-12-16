import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createNeatoCommand } from "../../src/commands/neato/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled neato writes JSON geometry, PostScript and linked image maps", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "",
    stderr = "";
  const result = await createNeatoCommand().execute({
    command: "neato",
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    args: createCommandArguments([
      "-Tjson0",
      "-o",
      "/graph.json",
      "-Tps",
      "-o",
      "/graph.ps",
      "-Tcmapx"
    ]).args,
    stdin: toByteSource('digraph G { a [URL="/a"]; a -> b }'),
    stdout: {
      async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
      }
    },
    stderr: {
      async write(bytes) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.ok(stdout.includes('<map id="G" name="G">'));
  assert.ok(stdout.includes('href="/a"'));
  const graph = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/graph.json")));
  assert.equal(graph.objects[0].name, "a");
  assert.equal(typeof graph.objects[0].pos, "string");
  assert.equal(graph.objects[0]._draw_, undefined);
  assert.deepEqual([graph.edges[0].tail, graph.edges[0].head], [0, 1]);
  assert.ok(
    new TextDecoder().decode(await readFuseFile(fs, "/graph.ps")).startsWith("%!PS-Adobe-3.0")
  );
});
