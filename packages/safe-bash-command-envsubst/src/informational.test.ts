import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createEnvsubstCommand } from "./index.js";

async function run(args: string[], env: Record<string, string> = {}) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await createEnvsubstCommand().execute({
    command: "envsubst", args: createCommandArguments(args).args,
    cwd: "/", env, fs: createMemoryFuseFileSystem(),
    stdin: { [Symbol.asyncIterator]() { throw new Error("must not read stdin"); } },
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    signal: new AbortController().signal,
  });
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// GNU gettext-runtime 0.22.5 envsubst.c usage/version output; option diagnostics
// recorded with GNU gettext-runtime 0.21 in LC_ALL=C (same getopt contract).
const help = `Usage: envsubst [OPTION] [SHELL-FORMAT]

Substitutes the values of environment variables.

Operation mode:
  -v, --variables             output the variables occurring in SHELL-FORMAT

Informative output:
  -h, --help                  display this help and exit
  -V, --version               output version information and exit

In normal operation mode, standard input is copied to standard output,
with references to environment variables of the form $VARIABLE or \${VARIABLE}
being replaced with the corresponding values.  If a SHELL-FORMAT is given,
only those environment variables that are referenced in SHELL-FORMAT are
substituted; otherwise all environment variables references occurring in
standard input are substituted.

When --variables is used, standard input is ignored, and the output consists
of the environment variables that are referenced in SHELL-FORMAT, one per line.

Report bugs in the bug tracker at <https://savannah.gnu.org/projects/gettext>
or by email to <bug-gettext@gnu.org>.
`;
const version = `envsubst (GNU gettext-runtime) 0.22.5
Copyright (C) 2003-2023 Free Software Foundation, Inc.
License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>
This is free software: you are free to change and redistribute it.
There is NO WARRANTY, to the extent permitted by law.
Written by Bruno Haible.
`;

test("envsubst prints complete GNU help without consuming stdin", async () => {
  assert.deepEqual(await run(["--help"]), { exitCode: 0, stdout: help, stderr: "" });
});

test("envsubst prints complete GNU version without consuming stdin", async () => {
  assert.deepEqual(await run(["--version"]), { exitCode: 0, stdout: version, stderr: "" });
});

for (const [option, diagnostic] of [
  ["--v", "option '--v' is ambiguous; possibilities: '--variables' '--version'"],
  ["--v=x", "option '--v=x' is ambiguous; possibilities: '--variables' '--version'"],
  ["--=x", "option '--=x' is ambiguous; possibilities: '--help' '--variables' '--version'"],
  ["--unknown", "unrecognized option '--unknown'"],
  ["--unknown=x", "unrecognized option '--unknown=x'"],
  ["--variables-extra", "unrecognized option '--variables-extra'"],
  ["--variables=x", "option '--variables' doesn't allow an argument"],
  ["--var=x", "option '--variables' doesn't allow an argument"],
  ["--help=x", "option '--help' doesn't allow an argument"],
  ["--he=", "option '--help' doesn't allow an argument"],
  ["--version=x", "option '--version' doesn't allow an argument"],
  ["--ver=", "option '--version' doesn't allow an argument"],
  ["-hx", "invalid option -- 'x'"],
  ["-?", "invalid option -- '?'"],
]) {
  test(`envsubst GNU diagnostic for ${option}`, async () => {
    assert.deepEqual(await run([option!]), {
      exitCode: 1, stdout: "",
      stderr: `envsubst: ${diagnostic}\nTry 'envsubst --help' for more information.\n`,
    });
  });
}

test("envsubst preserves operand diagnostics and variable listing without stdin", async () => {
  assert.deepEqual(await run(["-v"]), { exitCode: 1, stdout: "", stderr: "envsubst: missing arguments\n" });
  assert.deepEqual(await run(["a", "b"]), { exitCode: 1, stdout: "", stderr: "envsubst: too many arguments\n" });
  assert.deepEqual(await run(["--var", "$A ${B} $A"]), { exitCode: 0, stdout: "A\nB\nA\n", stderr: "" });
});

test("envsubst uses C messages without loading host translation catalogs", async () => {
  const env = { LC_ALL: "fr_FR.UTF-8", LC_MESSAGES: "de_DE.UTF-8", LANG: "pl_PL.UTF-8", LANGUAGE: "de:fr" };
  assert.deepEqual(await run(["--help"], env), { exitCode: 0, stdout: help, stderr: "" });
  assert.deepEqual(await run(["--version"], env), { exitCode: 0, stdout: version, stderr: "" });
  assert.deepEqual(await run(["--unknown"], env), {
    exitCode: 1, stdout: "",
    stderr: "envsubst: unrecognized option '--unknown'\nTry 'envsubst --help' for more information.\n",
  });
});
