import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { cmpCommands } from "../../src/commands/cmp/index.js";

test("bundled cmp preserves the original byte limit for verbose stream offsets", async t => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/left", Buffer.from("a"));
  const fs = { ...memory,
    async getattr(...args: Parameters<typeof memory.getattr>) {
      const stat = await memory.getattr(...args);
      return stat.type === "file" ? { ...stat, type: "character" as const } : stat;
    },
  };
  const shell = new Shell({ fs }).use(cmpCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("cmp -lbn9223372036854775807 /left -", { stdin: "b" });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stdout, "                  1 141 a    142 b\n");
  assert.equal(result.stderr, "");
});
