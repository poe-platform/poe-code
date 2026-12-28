import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "./index.js";
import { evalSyncDate } from "./date.js";

test("date applies unknown directive modifiers in async and sync execution", async () => {
  const command = createDateCommand();
  const args = ["-u", "-d", "@0", "+%8Q|%08Q|%^v|%#v|%-8Q|%_8K|%^8v|%8Y|%8%"];
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  // GNU coreutils date 9.4; uppercasing unknown v must not evaluate supported V.
  const expected = "     %8Q|0000%08Q|%^V|%#v|%-8Q|    %_8K|    %^8V|00001970|      %8%\n";
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  assert.equal(evalSyncDate(args, "UTC", command.execute), expected);
});
