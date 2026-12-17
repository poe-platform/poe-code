import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("printf timestamps retain strftime directives through shell execution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { TZ: "UTC", LC_ALL: "C" } }).use(printfCommands());
  try {
    const { stdout, stderr, exitCode } = await shell.exec("printf '%(%5Y|%^B|%P|%Y-%m-%d)T' 0");
    assert.deepEqual({ stdout, stderr, exitCode }, {
      stdout: "01970|JANUARY|am|1970-01-01", stderr: "", exitCode: 0
    });
  } finally { await shell.dispose(); }
});
