import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

test("date preserves misplaced colon widths in async and sync execution", async () => {
  const command = createDateCommand();
  const args = ["-d", "@0", "+%:8z|%:z|%8:z"];
  const values = createCommandArguments(args);
  const env = { LC_ALL: "C", TZ: "XXX0:01" };
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  // GNU coreutils 9.7 date.pl tz-5wf, tz-5, and tz-5w.
  const expected = "%:8z|-00:01|-0000:01\n";
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  assert.equal(evalSyncDate(args, env.TZ, command.execute), expected);
});
