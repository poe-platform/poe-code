import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

test("GNU date/ns-relative in async and sync execution", async () => {
  const args = ["--iso=ns", "-d1970-01-01 00:00:00.1234567 UTC +961062237.987654321 sec"];
  const values = createCommandArguments(args);
  const expected = "2000-06-15T09:43:58,111111021+00:00\n";
  let stdout = "", stderr = "";
  const result = await createDateCommand().execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env: { TZ: "UTC0", LC_ALL: "C" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  assert.equal(evalSyncDate(args, "UTC0"), expected);
});
