import assert from "node:assert/strict";
import { test } from "node:test";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { touchCommands } from "../../src/commands/touch/index.js";

test("bundled touch accepts embedded timezones and weekdays with a time", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(touchCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(`TZ=UTC touch -d 'TZ="America/New_York" 2024-01-05 12:00:00.123456789' /zoned &&
    touch -d '@1704412800' /reference && TZ=UTC touch -r /reference -d 'next Friday 12:00' /weekday`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  for (const [path, expected] of [["/zoned", 1704474000123456789n], ["/weekday", 1705060800000000000n]] as const) {
    const stat = await statFusePath(fs, path);
    assert.equal(stat.atimeNs, expected);
    assert.equal(stat.mtimeNs, expected);
  }
});
