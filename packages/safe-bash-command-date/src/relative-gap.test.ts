import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

// Recorded GNU date 9.4 and 9.12 output.
for (const [timezone, input, expected] of [
  ["America/New_York", "2024-03-09 02:30:00.123456789 1 day", "2024-03-10 03:30:00.123456789 -0400 EDT | 1710055800.123456789\n"],
  ["America/New_York", "2024-03-11 02:30:00.123456789 1 day ago", "2024-03-10 03:30:00.123456789 -0400 EDT | 1710055800.123456789\n"],
  ["Australia/Lord_Howe", "2024-10-05 02:15 1 day", "2024-10-06 02:45:00.000000000 +1100 +11 | 1728143100.000000000\n"],
  ["Pacific/Apia", "2011-12-29 12:00 1 day", "2011-12-31 12:00:00.000000000 +1400 +14 | 1325282400.000000000\n"],
  ["Pacific/Apia", "2011-12-31 12:00 1 day ago", "2011-12-29 12:00:00.000000000 -1000 -10 | 1325196000.000000000\n"],
] as const) {
  test(`date normalizes ${input} in ${timezone} in async and sync execution`, async () => {
    const command = createDateCommand();
    const values = createCommandArguments(["-d", input, "+%Y-%m-%d %H:%M:%S.%N %z %Z | %s.%N"]);
    const fs = createMemoryFuseFileSystem();
    try {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "date", args: values.args, argumentValues: values, cwd: "/", fs,
        env: { TZ: timezone, LC_ALL: "C" }, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
      assert.equal(evalSyncDate(values.args, timezone, command.execute), expected);
    } finally { await fs.destroy(); }
  });
}
