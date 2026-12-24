import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

test("GNU date/datevtime-1 in async and sync execution", async () => {
  const args = ["-u", "-d", "000909", "+%Y-%m-%d %T"];
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createDateCommand().execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, {
    exitCode: 0, stdout: "2000-09-09 00:00:00\n", stderr: "",
  });
  assert.equal(evalSyncDate(args, undefined), "2000-09-09 00:00:00\n");
});
