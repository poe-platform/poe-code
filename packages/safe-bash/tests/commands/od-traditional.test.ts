import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { basicCommands } from "../../src/commands/basic.js";
import { odCommands } from "../../src/commands/od/index.js";

test("published od retains traditional labels through shell composition", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(odCommands());
  for (const command of basicCommands()) shell.commands.register(command);
  try {
    for (const script of [
      "od --traditional - 0 16",
      "printf abcd | od --traditional 0 16",
      "printf abcd > /input; od --traditional /input 0 16",
      'value=$(od --traditional /input 0 16); printf "%s\\n" "$value"',
    ]) {
      const result = await shell.exec(script, { stdin: "abcd" });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "0000000 (0000016) 061141 062143\n0000004 (0000022)\n", script);
    }
  } finally { await shell.dispose(); }
});
