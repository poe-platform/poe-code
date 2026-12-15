import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

test("printed option-like aliases replay into a shell session", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());
  const session = shell.createSession();
  context.after(() => session.dispose());

  const defined = await session.exec("shopt -s expand_aliases; alias -- -dash='echo dash'");
  assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);
  const listing = await session.exec("alias");
  assert.deepEqual([listing.stderr, listing.exitCode], ["", 0]);
  const removed = await session.exec("unalias -a");
  assert.deepEqual([removed.stdout, removed.stderr, removed.exitCode], ["", "", 0]);
  const replayed = await session.exec(listing.stdout);
  assert.deepEqual([replayed.stdout, replayed.stderr, replayed.exitCode], ["", "", 0]);
  const executed = await session.exec("-dash");
  assert.deepEqual([executed.stdout, executed.stderr, executed.exitCode], ["dash\n", "", 0]);
  assert.equal((await session.exec("alias")).stdout, listing.stdout);
});
