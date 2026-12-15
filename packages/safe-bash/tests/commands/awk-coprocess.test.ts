import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createStandardCommands } from "../../src/commands/index.js";
import { textProgramCommands } from "../../src/commands/text-programs/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";

test("published awk exchanges records with a single virtual coprocess", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry(createStandardCommands()) });
  await shell.use(textProgramCommands());
  try {
    const result = await shell.exec(`awk 'BEGIN { c="cat"; print "first" |& c; c |& getline x; print x; print "second" |& c; c |& getline x; print x; print close(c,"to"); print (c |& getline x); print close(c,"from") }'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "first\nsecond\n0\n0\n0\n");
    const ordinary = await shell.exec(`awk 'BEGIN { print "neighbor" | "cat"; close("cat") }'`);
    assert.equal(ordinary.exitCode, 0, ordinary.stderr);
    assert.equal(ordinary.stdout, "neighbor\n");
  } finally { await shell.dispose(); }
});
