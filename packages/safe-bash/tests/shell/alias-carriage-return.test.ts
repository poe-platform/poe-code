import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";

test("published alias preserves carriage-return names across shell invocations", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  context.after(() => session.dispose());

  const defined = await session.exec("alias $'a\\rb=v'");
  assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);
  const queried = await session.exec("alias $'a\\rb'");
  assert.deepEqual([queried.stdout, queried.stderr, queried.exitCode], ["alias a\rb='v'\n", "", 0]);
});
