import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDateCommands } from "../../src/commands/date/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled date preserves raw format bytes through shell arguments and file input", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(createDateCommands()) });
  try {
    for (const script of [
      "date -u -d @0 $'+A\\xffB%F\\xfeC'",
      "date -u --file=- $'+A\\xffB%F\\xfeC'",
    ]) {
      const result = await shell.exec(script, { stdin: "@0\n", env: { LC_ALL: "C", TZ: "UTC" } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), "41ff42313937302d30312d3031fe430a");
      assert.equal(result.stderr, "");
    }
  } finally { await shell.dispose(); }
});
