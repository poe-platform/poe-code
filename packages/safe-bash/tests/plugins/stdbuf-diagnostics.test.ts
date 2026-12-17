import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { stdbufCommands } from "../../src/commands/stdbuf/index.js";

test("published stdbuf preserves usage diagnostics and invokes only valid commands", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(stdbufCommands());
  t.after(() => shell.dispose());
  let invoked = false;
  shell.register({ name: "probe", async execute(context) {
    invoked = true;
    await context.stdout.write(new TextEncoder().encode("child\n"));
    return { exitCode: 42 };
  } });
  const rejected = await shell.exec("stdbuf -iL probe");
  assert.equal(rejected.exitCode, 125);
  assert.equal(rejected.stdout, "");
  assert.equal(rejected.stderr, "stdbuf: line buffering standard input is meaningless\nTry 'stdbuf --help' for more information.\n");
  assert.equal(invoked, false);
  const accepted = await shell.exec("stdbuf -oL probe");
  assert.equal(accepted.exitCode, 42);
  assert.equal(accepted.stdout, "child\n");
  assert.equal(accepted.stderr, "");
  assert.equal(invoked, true);
});
