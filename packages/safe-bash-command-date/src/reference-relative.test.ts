import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

// GNU relative-date results with the same base instants as the Touch fixtures.
for (const [clock, input, expected] of [
  [1709996400123, "1 day", "1710082800.123000000\n"],
  [1730563200987, "1 day", "1730649600.987000000\n"],
  [1709996400123, "1 month", "1712674800.123000000\n"],
  [1730563200987, "1 year", "1762099200.987000000\n"],
  [1709996400123, "24 hours", "1710082800.123000000\n"],
  [1709996400123, "2024-03-09 12:00:00 1 day", "1710086400.000000000\n"],
] as const) {
  test(`date ${input} with virtual clock ${clock} in async and sync execution`, async () => {
    const command = createDateCommand({ clock: () => clock });
    const values = createCommandArguments(["-d", input, "+%s.%N"]);
    const fs = createMemoryFuseFileSystem();
    try {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "date", args: values.args, argumentValues: values, cwd: "/", fs,
        env: { TZ: "America/New_York", LC_ALL: "C" }, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
      assert.equal(evalSyncDate(values.args, "America/New_York", command.execute), expected);
    } finally { await fs.destroy(); }
  });
}
