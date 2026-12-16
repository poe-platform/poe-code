import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, settings } from "./internal.js";
import { suffixFormatter } from "./options.js";
import { createCsplitCommand } from "./index.js";

// printf integer grouping: group significant digits before precision/width padding.
for (const [env, format, expected] of [
  [{ LC_ALL: "en_US.UTF-8" }, "%'u", "1,000"],
  [{ LC_NUMERIC: "de_DE.UTF-8", LANG: "en_US.UTF-8" }, "%'u", "1.000"],
  [{ LANG: "en_US.UTF-8" }, "%'08u", "0001,000"],
  [{ LANG: "en_US.UTF-8" }, "%'8.7u", " 001,000"],
  [{ LANG: "en_US.UTF-8" }, "%'u", "1,000"],
  [{ LC_ALL: "C", LC_NUMERIC: "en_US.UTF-8" }, "%'u", "1000"],
  [{ LC_ALL: "C.UTF-8" }, "%'u", "1000"],
  [{ LC_ALL: "POSIX" }, "%'u", "1000"],
  [{ LC_ALL: "en_US.UTF-8" }, "%08u", "00001000"],
] as const) {
  test(`suffix ${format} with ${JSON.stringify(env)}`, () => {
    const context: CommandContext = { env, signal: new AbortController().signal, command: "csplit", args: [], cwd: "/", fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
    const formatIndex = suffixFormatter({ prefix: "xx", suffix: format, digits: 2, keep: false, elide: false, quiet: false, suppress: false, operands: [] }, new Budget(context, settings({})));
    assert.equal(formatIndex(1000), expected);
  });
}

test("grouped suffixes create the expected files and byte counts", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  const result = await createCsplitCommand().execute({
    command: "csplit", args: ["-b", "%'u", "-", "1", "{999}"], cwd: "/", env: { LC_NUMERIC: "en_US.UTF-8" }, fs,
    stdin: toByteSource("x\n".repeat(1001)), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout, "0\n" + "2\n".repeat(999) + "4\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx999")), "x\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx1,000")), "x\nx\n");
  await assert.rejects(readFuseFile(fs, "/xx1000"), { code: "ENOENT" });
});
