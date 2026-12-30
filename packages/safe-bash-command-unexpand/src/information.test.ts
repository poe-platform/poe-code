import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createUnexpandCommand } from "./index.js";

async function run(args: readonly string[], posix: string | undefined) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createUnexpandCommand().execute({
    command: "unexpand", args: values.args, argumentValues: values, cwd: "/",
    env: { LC_ALL: "C", ...(posix === undefined ? {} : { POSIXLY_CORRECT: posix }) },
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// Recorded GNU coreutils expectations; tests never invoke host commands.
for (const posix of [undefined, "1", ""]) {
  for (const info of ["--help", "--h", "--version", "--v"]) {
    for (const tabs of [["-t", "bad"], ["-atbad"], ["--tabs=bad"], ["--ta", "bad"]]) {
      test(`invalid tabs precede ${info}: ${tabs.join(" ")}, POSIX=${String(posix)}`, async () => {
        const result = await run([...tabs, info], posix);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /tab size contains invalid character/);
      });
    }
    for (const args of [[info, "-t", "bad"], ["-t", "4", info], ["-4", info],
      ["-t", "0", info], ["-t", "4,2", info], ["-t", "4,/8,+4", info]]) {
      test(`information ordering: ${args.join(" ")}, POSIX=${String(posix)}`, async () => {
        const result = await run(args, posix);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.match(result.stdout, info.startsWith("--h") ? /^Usage: unexpand / : /^unexpand \(/);
        assert.equal(result.stderr, "");
      });
    }
  }
  for (const args of [["-t", "bad"], ["-t", "0"], ["-t", "4,2"], ["-t", "4,/8,+4"], ["-t"], ["-t", "--help", "--version"], ["--tabs=--version", "--help"],
    ["-t", "+4,+8", "--help"], ["-t", "4+2", "--version"], ["--help=yes"], ["--unknown", "--help"]]) {
    test(`reject invalid option before information: ${args.join(" ")}, POSIX=${String(posix)}`, async () => {
      const result = await run(args, posix);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /unexpand: /);
    });
  }
}
