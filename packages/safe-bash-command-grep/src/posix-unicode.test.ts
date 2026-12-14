import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { RegexExecutor } from "safe-bash-regex-engine/execution/portable";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { createGrepCommands } from "./grep.js";

for (const [args, input, expected] of [
  [["-o", "[[:alpha:]]*"], "héllo wörld\n", "héllo\nwörld\n"],
  [["-c", "[[:upper:]][[:upper:]]"], "ÀB\n", "1\n"],
  [["-c", "^[[:lower:]]$"], "é\n", "1\n"],
  [["-o", "[[:alnum:]]\\+"], "naïve1\n", "naïve1\n"],
  [["-Eo", "[[:alpha:]]+"], "é😀az\n", "é\naz\n"],
  [["-o", "[^[:alpha:]]"], "é1_😀\n", "1\n_\n😀\n"],
  [["-o", "[[:upper:]]"], "ÀéΣσ𐐀𐐨\n", "À\nΣ\n𐐀\n"],
  [["-o", "[[:lower:]]"], "ÀéΣσ𐐀𐐨\n", "é\nσ\n𐐨\n"],
  [["-io", "[[:upper:]]"], "ÀéΣσ𐐀𐐨\n", "À\né\nΣ\nσ\n𐐀\n𐐨\n"],
  [["-io", "[[:lower:]]"], "ÀéΣσ𐐀𐐨\n", "À\né\nΣ\nσ\n𐐀\n𐐨\n"],
  [["-bo", "[[:alpha:]]"], "😀éA\n", "4:é\n6:A\n"],
  [["-e", "é", "-e", "\\ba"], "a\nxé\né\n", "a\nxé\né\n"],
  [["-Eob", "(?i:é)"], "é\nÃ©\n", "0:é\n"],
  [["-bo", "\\baxé"], "axé\naxÃ©\n", "0:axé\n"],
] as const) {
  test(`grep C.UTF-8 POSIX classes: ${args.join(" ")} on ${JSON.stringify(input)}`, async t => {
    const executor = new RegexExecutor(createBoundedRegexProvider());
    t.after(() => executor.dispose());
    const values = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createGrepCommands(executor, { ergonomicRegex: true })[0]!.execute({
      command: "grep", args: values.args, argumentValues: values, cwd: "/work", env: { LC_ALL: "C.UTF-8" },
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  });
}

for (const flags of [[], ["-a"]]) test(`grep ${flags.join(" ")} retains byte-pattern admission when a VM pattern file is not UTF-8`, async t => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  t.after(() => executor.dispose());
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/patterns", Uint8Array.from([255, 10, 92, 98, 97, 10]));
  const values = createCommandArguments([...flags, "-f", "/patterns"]);
  let stdout = "", stderr = "";
  const result = await createGrepCommands(executor, { ergonomicRegex: true })[0]!.execute({
    command: "grep", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs, stdin: toByteSource("a\n\ufffd\n"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "a\n", stderr: "" });
});
