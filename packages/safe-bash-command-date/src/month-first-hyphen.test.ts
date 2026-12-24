import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

// GNU coreutils 9.7 date/moname-d-y: original input and recorded output.
test("date --iso accepts month-first hyphenated input in async and sync execution", async () => {
  const args = ["--iso", "-d", "May-23-2003"];
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createDateCommand().execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C", TZ: "UTC0" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "2003-05-23\n", stderr: "" });
  assert.equal(evalSyncDate(args, undefined), "2003-05-23\n");
});
