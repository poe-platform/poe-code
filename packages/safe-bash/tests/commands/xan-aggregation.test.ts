import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { xanCommands } from "../../src/commands/xan/index.js";

test("published xan aggregates expressions and reports extended statistics through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.csv", new TextEncoder().encode("a,b\n1,2\n3,4\n"));
  const shell = new Shell({ fs }).use(xanCommands());
  t.after(() => shell.dispose());
  const aggregate = await shell.exec("xan agg 'sum(a+b) as total' /data.csv");
  assert.equal(aggregate.exitCode, 0, aggregate.stderr);
  assert.equal(aggregate.stderr, "");
  assert.equal(aggregate.stdout, "total\n10\n");
  const stats = await shell.exec("xan stats -q -c -s a /data.csv -o /stats.csv");
  assert.equal(stats.exitCode, 0, stats.stderr);
  assert.equal(stats.stdout, "");
  assert.equal(stats.stderr, "");
  const output = new TextDecoder().decode(await readFuseFile(fs, "/stats.csv"));
  assert.ok(output.includes("q1,median,q3,log_dist"));
  assert.ok(output.includes("cardinality,mode,tied_for_mode"));
});
