import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

// Recorded GNU coreutils 9.4 and 9.10 results with LC_ALL=C and TZ=UTC.
for (const [input, expected] of [
  ["2024-01-15 12:00:00 +1 day", "2024-01-16 11:00:00 1705402800\n"],
  ["2024-01-15 12:00:00 UTC +1 day", "2024-01-16 12:00:00 1705406400\n"],
  ["2024-01-15 12:00:00 +2 day", "2024-01-16 10:00:00 1705399200\n"],
  ["2024-01-15 12:00:00 UTC +2 day", "2024-01-17 12:00:00 1705492800\n"],
  ["2024-01-15 12:00:00 -2 day", "2024-01-16 14:00:00 1705413600\n"],
  ["2024-01-15 12:00:00 UTC -2 day", "2024-01-13 12:00:00 1705147200\n"],
  ["2024-01-15 12:00:00 +1 month", "2024-02-15 11:00:00 1707994800\n"],
  ["2024-01-15 12:00:00 UTC +1 month", "2024-02-15 12:00:00 1707998400\n"],
  ["2024-01-15 12:00:00 +2 month", "2024-02-15 10:00:00 1707991200\n"],
  ["2024-01-15 12:00:00 UTC +2 month", "2024-03-15 12:00:00 1710504000\n"],
  ["2024-01-15 12:00:00 -2 month", "2024-02-15 14:00:00 1708005600\n"],
  ["2024-01-15 12:00:00 UTC -2 month", "2023-11-15 12:00:00 1700049600\n"],
  ["2024-01-15 12:00:00 +1 hour", "2024-01-15 12:00:00 1705320000\n"],
  ["2024-01-15 12:00:00 UTC +1 hour", "2024-01-15 13:00:00 1705323600\n"],
  ["2024-01-15 12:00:00 +2 hour", "2024-01-15 11:00:00 1705316400\n"],
  ["2024-01-15 12:00:00 UTC +2 hour", "2024-01-15 14:00:00 1705327200\n"],
  ["2024-01-15 12:00:00 -2 hour", "2024-01-15 15:00:00 1705330800\n"],
  ["2024-01-15 12:00:00 UTC -2 hour", "2024-01-15 10:00:00 1705312800\n"],
  ["2024-01-15 12:00:00 +1 year", "2025-01-15 11:00:00 1736938800\n"],
  ["2024-01-15 12:00:00 UTC +1 year", "2025-01-15 12:00:00 1736942400\n"],
  ["2024-01-15 12:00:00 +2 year", "2025-01-15 10:00:00 1736935200\n"],
  ["2024-01-15 12:00:00 UTC +2 year", "2026-01-15 12:00:00 1768478400\n"],
  ["2024-01-15 12:00:00 -2 year", "2025-01-15 14:00:00 1736949600\n"],
  ["2024-01-15 12:00:00 UTC -2 year", "2022-01-15 12:00:00 1642248000\n"],
  ["2024-01-15 12:00:00 2 days", "2024-01-17 12:00:00 1705492800\n"],
  ["2024-01-15 +2 days", "2024-01-17 00:00:00 1705449600\n"],
  ["2024-01-15 12:00:00 +0200 2 days", "2024-01-17 10:00:00 1705485600\n"],
  ["2024-01-15 12:00:00 +02:00 2 days", "2024-01-17 10:00:00 1705485600\n"],
  ["2024-01-15 12:00:00 +2", "2024-01-15 10:00:00 1705312800\n"],
] as const) {
  test(`numeric clock-zone precedence in async and sync date: ${input}`, async () => {
    const command = createDateCommand();
    const values = createCommandArguments(["-u", "-d", input, "+%F %T %s"]);
    const fs = createMemoryFuseFileSystem();
    try {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "date", args: values.args, argumentValues: values, cwd: "/", fs,
        env: { TZ: "UTC", LC_ALL: "C" }, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
      assert.equal(evalSyncDate(values.args, "UTC", command.execute), expected);
    } finally { await fs.destroy(); }
  });
}
