import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createCmpCommand, cmpCommand } from "./index.js";

// GNU diffutils 3.12 C-locale help: src/cmp.c usage and
// lib/version-etc.c emit_bug_reporting_address in the official source release.
const help = `Usage: cmp [OPTION]... FILE1 [FILE2 [SKIP1 [SKIP2]]]
Compare two files byte by byte.

The optional SKIP1 and SKIP2 specify the number of bytes to skip
at the beginning of each file (zero by default).

Mandatory arguments to long options are mandatory for short options too.
  -b, --print-bytes          print differing bytes
  -i, --ignore-initial=SKIP         skip first SKIP bytes of both inputs
  -i, --ignore-initial=SKIP1:SKIP2  skip first SKIP1 bytes of FILE1 and
                                      first SKIP2 bytes of FILE2
  -l, --verbose              output byte numbers and differing byte values
  -n, --bytes=LIMIT          compare at most LIMIT bytes
  -s, --quiet, --silent      suppress all normal output
      --help                 display this help and exit
  -v, --version              output version information and exit

SKIP values may be followed by the following multiplicative suffixes:
kB 1000, K 1024, MB 1,000,000, M 1,048,576,
GB 1,000,000,000, G 1,073,741,824, and so on for T, P, E, Z, Y.

If a FILE is '-' or missing, read standard input.
Exit status is 0 if inputs are the same, 1 if different, 2 if trouble.

Report bugs to: bug-diffutils@gnu.org
GNU diffutils home page: <https://www.gnu.org/software/diffutils/>
General help using GNU software: <https://www.gnu.org/gethelp/>
`;

for (const args of [["--help"], ["--he"], ["missing", "--help"], ["--help", "--invalid"], ["--help", "--version"]]) {
  test(`cmp ${args.join(" ")} matches GNU help without accessing inputs`, async () => {
    const values = createCommandArguments(args);
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    const result = await createCmpCommand().execute({
      command: "cmp", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
      fs: { ...fs, async lookup() { assert.fail("help must not access files"); } },
      stdin: { [Symbol.asyncIterator]() { assert.fail("help must not acquire stdin"); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: help, stderr: "" });
  });
}

test("default shell help shares the GNU text while version keeps the virtual identity", async () => {
  for (const [factory, args, expected] of [
    [cmpCommand, ["--help"], help],
    [cmpCommand, ["--version"], "cmp (virtual-bash)\n"],
    [createCmpCommand, ["--version", "--help"], "cmp (virtual-bash, GNU diffutils 3.12 profile)\n"],
  ] as const) {
    let stdout = "", stderr = "";
    const result = await factory().execute({
      command: "cmp", args, cwd: "/", env: { LC_ALL: "C" }, fs: createMemoryFuseFileSystem(),
      stdin: { [Symbol.asyncIterator]() { assert.fail("information must not acquire stdin"); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  }
});
