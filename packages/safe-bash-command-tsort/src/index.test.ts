import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTsortCommand } from "./index.js";

for (const locale of ["C", "C.UTF-8"]) {
 for (const args of [[""], [], ["-"], ["."]]) {
  test(`tsort input selection: ${JSON.stringify(args)} (${locale})`, async () => {
   const values = createCommandArguments(args);
   let stdout = "";
   let stderr = "";
   const result = await createTsortCommand().execute({
    command: "tsort", args: values.args, argumentValues: values, cwd: "/",
    env: { LC_ALL: locale }, fs: createMemoryFuseFileSystem(), stdin: toByteSource("a b"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
   });
   const readsStdin = args.length === 0 || args[0] === "-";
   assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
    exitCode: readsStdin ? 0 : 1,
    stdout: readsStdin ? "a\nb\n" : "",
    stderr: readsStdin ? "" : args[0] === ""
     ? "tsort: '': No such file or directory\n"
     : "tsort: .: read error: Is a directory\n",
   });
  });
 }
}

for (const operand of [".", "empty"]) {
 test(`tsort distinguishes a directory from an empty file: ${operand}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/empty", new Uint8Array());
  const values = createCommandArguments([operand]);
  let stdout = "";
  let stderr = "";
  const result = await createTsortCommand().execute({
   command: "tsort", args: values.args, argumentValues: values, cwd: "/", env: {},
   fs: fs, stdin: toByteSource(""),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
   exitCode: operand === "." ? 1 : 0,
   stdout: "",
   stderr: operand === "." ? "tsort: .: read error: Is a directory\n" : "",
  });
 });
}

// GNU coreutils 9.10, C locale: src/tsort.c and shared help/version text.
const help = `Usage: tsort [OPTION] [FILE]
Write totally ordered list consistent with the partial ordering in FILE.

With no FILE, or when FILE is -, read standard input.

      --help
         display this help and exit
      --version
         output version information and exit

GNU coreutils online help: <https://www.gnu.org/software/coreutils/>
Report any translation bugs to <https://translationproject.org/team/>
Full documentation <https://www.gnu.org/software/coreutils/tsort>
or available locally via: info '(coreutils) tsort invocation'
`;
const version = `tsort (GNU coreutils) 9.10
Copyright (C) 2026 Free Software Foundation, Inc.
License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.
This is free software: you are free to change and redistribute it.
There is NO WARRANTY, to the extent permitted by law.

Written by Mark Kettenis.
`;

for (const [args, expected] of [
  [["--help"], help],
  [["--he"], help],
  [["--hel"], help],
  [["f", "--help"], help],
  [["--help", "f"], help],
  [["f", "--h"], help],
  [["missing", "--help"], help],
  [["f", "extra", "--help"], help],
  [["--help", "--"], help],
  [["--help", "--version"], help],
  [["--help", "--bogus"], help],
  [["--version"], version],
  [["--ver"], version],
  [["f", "--version"], version],
  [["--version", "f"], version],
  [["f", "--v"], version],
  [["--version", "--help"], version],
  [["--version", "--"], version],
] as const) {
  test(`tsort honors the first information option: ${args.join(" ")}`, async () => {
    const values = createCommandArguments([...args]);
    let stdout = "";
    let stderr = "";
    const result = await createTsortCommand().execute({
      command: "tsort", args: values.args, argumentValues: values, cwd: "/", env: {},
      get fs(): never { throw new Error("information options must not access the filesystem"); },
      get stdin(): never { throw new Error("information options must not read stdin"); },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, expected);
    assert.equal(stderr, "");
  });
}

for (const [args, posix, exitCode, expected] of [
  [["--", "--help"], false, 0, "a\nb\n"],
  [["--", "--version"], false, 0, "a\nb\n"],
  [["f", "--", "--help"], false, 1, "extra operand '--help'"],
  [["f", "--help"], true, 1, "extra operand '--help'"],
  [["f", "--version"], true, 1, "extra operand '--version'"],
  [["--help", "f"], true, 0, "Usage: tsort"],
  [["--v", "f"], true, 0, "tsort (GNU coreutils) 9.10"],
  [["--bogus", "--help"], false, 1, "unrecognized option '--bogus'"],
  [["-x", "--help"], false, 1, "invalid option -- 'x'"],
  [["--help=x"], false, 1, "option '--help' doesn't allow an argument"],
  [["--help="], false, 1, "option '--help' doesn't allow an argument"],
  [["--h=x"], false, 1, "option '--help' doesn't allow an argument"],
  [["--hel=x=y"], false, 1, "option '--help' doesn't allow an argument"],
  [["--version=2"], false, 1, "option '--version' doesn't allow an argument"],
  [["--version="], false, 1, "option '--version' doesn't allow an argument"],
  [["--ver=2"], false, 1, "option '--version' doesn't allow an argument"],
  [["--v="], false, 1, "option '--version' doesn't allow an argument"],
  [["--bogus=x"], false, 1, "unrecognized option '--bogus=x'"],
  [["--helper=x"], false, 1, "unrecognized option '--helper=x'"],
  [["--", "--help=x"], false, 0, "a\nb\n"],
  [["--", "--ver=2"], false, 0, "a\nb\n"],
  [["--help=x"], true, 1, "option '--help' doesn't allow an argument"],
  [["f", "--help=x"], true, 1, "extra operand '--help=x'"],
] as const) {
  test(`tsort respects parsing boundaries: ${args.join(" ")} (POSIX=${posix})`, async () => {
    const fs = createMemoryFuseFileSystem();
    for (const file of ["f", "--help", "--version", "--help=x", "--ver=2"]) {
      await writeFuseFile(fs, `/${file}`, new TextEncoder().encode("a b"));
    }
    const values = createCommandArguments([...args]);
    let stdout = "";
    let stderr = "";
    const result = await createTsortCommand().execute({
      command: "tsort", args: values.args, argumentValues: values, cwd: "/",
      env: posix ? { POSIXLY_CORRECT: "1" } : {}, fs: fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, exitCode, stderr);
    if (exitCode === 0) {
      assert.ok(stdout.startsWith(expected), stdout);
      assert.equal(stderr, "");
    } else {
      assert.equal(stdout, "");
      assert.equal(stderr, `tsort: ${expected}\nTry 'tsort --help' for more information.\n`);
    }
  });
}
