import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { agentCommands } from "../src/plugins/index.js";

// Independent datetime/zoneinfo expectations, including 30-minute and two-hour folds.
for (const [TZ, time, expected] of [
  ["America/New_York", 1730613599, "2024-11-03 01:59:59 -0400"],
  ["America/New_York", 1730613600, "2024-11-03 01:00:00 -0500"],
  ["Europe/Dublin", 1729990799, "2024-10-27 01:59:59 +0100"],
  ["Europe/Dublin", 1729990800, "2024-10-27 01:00:00 +0000"],
  ["Australia/Lord_Howe", 1712415599, "2024-04-07 01:59:59 +1100"],
  ["Australia/Lord_Howe", 1712415600, "2024-04-07 01:30:00 +1030"],
  ["Antarctica/Troll", 1729990799, "2024-10-27 02:59:59 +0200"],
  ["Antarctica/Troll", 1729990800, "2024-10-27 01:00:00 +0000"],
  ["America/New_York", 1719792000, "2024-06-30 20:00:00 -0400"],
  ["UTC", 1730613600, "2024-11-03 06:00:00 +0000"],
  ["JST-9", 1730613600, "2024-11-03 15:00:00 +0900"],
] as const) {
  test(`bundled jq preserves ${time} in ${TZ}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(agentCommands());
    try {
      const result = await shell.exec(`TZ=${TZ} jq -nc '${time} | strflocaltime("%F %T %z")'`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, JSON.stringify(expected) + "\n");
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
