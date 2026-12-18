import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

test("redirect at the end of an alias retains its source in a short sourced script", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs, cwd: "/work", env: { LC_ALL: "C", HOME: "/work", PATH: "/bin:/usr/bin" }, backgroundJobs: true });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());

  const result = await shell.exec("shopt -s expand_aliases; echo 'go row' >alib; alias go='echo result >output'\nsource ./alib; echo $(<output)", { stdin: "" });

  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["result row\n", "", 0]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "result row\n");
});
