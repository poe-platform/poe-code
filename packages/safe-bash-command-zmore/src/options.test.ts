import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZmoreCommand } from "./index.js";

// GNU gzip 1.12's zmore checks only $1: --h*, --v*, --, then -?*.
// Every remaining argument is a literal gzip operand, including +LINE.
const help = "Usage: zmore [OPTION]... [FILE]...\nLike 'more', but operate on the uncompressed contents of any compressed FILEs.\n";
const version = "zmore (safe-bash virtual implementation)\n";
for (const [argv, expected, exitCode = 0] of [
  [["--help"], help], [["--h"], help], [["--hello", "missing"], help],
  [["--version"], version], [["--v"], version], [["--verbose"], version],
  ...["-s", "-N", "-h", "-V", "-?", "--unknown", "--squeeze"].map(option => [
    [option, "--help"], `zmore: ${option}: unknown option; try 'zmore --help' for help\n`, 1,
  ] as const),
  [["--", "-s"], "::::::::::::::\n-s\n::::::::::::::\nliteral\n"],
  [["--", "--help"], "::::::::::::::\n--help\n::::::::::::::\nliteral\n"],
  [["+2"], "::::::::::::::\n+2\n::::::::::::::\nliteral\n"],
  [["--", "--"], "::::::::::::::\n--\n::::::::::::::\nliteral\n"],
  [["plain", "--version", "-s", "+2"],
    "::::::::::::::\nplain\n::::::::::::::\nplain\n" +
    "::::::::::::::\n--version\n::::::::::::::\nliteral\n" +
    "::::::::::::::\n-s\n::::::::::::::\nliteral\n" +
    "::::::::::::::\n+2\n::::::::::::::\nliteral\n"],
  [[], "stdin\n"], [["--"], "stdin\n"], [["-"], "stdin\n"],
  [["plain"], "::::::::::::::\nplain\n::::::::::::::\nplain\n"],
] as const) {
  test(`zmore wrapper arguments: ${argv.join(" ") || "stdin"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const compressed = gzipSync("literal\n");
    for (const file of ["-s", "--help", "--version", "+2", "--"]) await writeFuseFile(fs, `/${file}`, compressed);
    await writeFuseFile(fs, "/plain", new TextEncoder().encode("plain\n"));
    const args = createCommandArguments([...argv]);
    let stdout = "", stderr = "";
    const result = await createZmoreCommand().execute({
      command: "zmore", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
      stdin: toByteSource("stdin\n"), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, {
      exitCode, stdout: exitCode ? "" : expected, stderr: exitCode ? expected : "",
    });
    assert.deepEqual(await readFuseFile(fs, "/-s"), new Uint8Array(compressed));
  });
}
