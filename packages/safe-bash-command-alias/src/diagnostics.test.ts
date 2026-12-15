import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createAliasCommand } from "./index.js";

// Recorded from GNU Bash 5.2, LC_ALL=C; omit the host's script/line prefix.
const help = "alias: alias [-p] [name[=value] ... ]\n"
  + "    Define or display aliases.\n    \n"
  + "    Without arguments, `alias' prints the list of aliases in the reusable\n"
  + "    form `alias NAME=VALUE' on standard output.\n    \n"
  + "    Otherwise, an alias is defined for each NAME whose VALUE is given.\n"
  + "    A trailing space in VALUE causes the next word to be checked for\n"
  + "    alias substitution when the alias is expanded.\n    \n"
  + "    Options:\n      -p\tprint all defined aliases in a reusable format\n    \n"
  + "    Exit Status:\n"
  + "    alias returns true unless a NAME is supplied for which no alias has been\n"
  + "    defined.\n";

for (const { args, stdout, stderr, exitCode, added = [] } of [
  { args: ["--help", "new=value"], stdout: help, stderr: "", exitCode: 2 },
  { args: ["-p", "--help"], stdout: help, stderr: "", exitCode: 2 },
  ...["-x", "-px", "--bad"].map(option => ({
    args: [option, "new=value"], stdout: "", exitCode: 2,
    stderr: `alias: ${option === "--bad" ? "--" : "-x"}: invalid option\nalias: usage: alias [-p] [name[=value] ... ]\n`,
  })),
  { args: ["bad name=value"], stdout: "", stderr: "alias: `bad name': invalid alias name\n", exitCode: 1 },
  { args: ["=value"], stdout: "", stderr: "alias: =value: not found\n", exitCode: 1 },
  { args: ["=value", "empty=", "empty", "known"], stdout: "alias empty=''\nalias known='echo known'\n",
    stderr: "alias: =value: not found\n", exitCode: 1, added: [["empty", ""]] },
  { args: ["--", "--help"], stdout: "", stderr: "alias: --help: not found\n", exitCode: 1 },
  { args: ["known", "--help"], stdout: "alias known='echo known'\n", stderr: "alias: --help: not found\n", exitCode: 1 },
  { args: ["new=value", "new"], stdout: "alias new='value'\n", stderr: "", exitCode: 0, added: [["new", "value"]] },
]) {
  test(`alias matches Bash diagnostics for ${JSON.stringify(args)}`, async () => {
    const aliases = new Map([["known", "echo known"]]);
    const output = { stdout: "", stderr: "" };
    const context = {
      args, signal: new AbortController().signal,
      stdout: { write(bytes: Uint8Array) { output.stdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { output.stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    assert.deepEqual(await createAliasCommand({ aliases }).execute(context), { exitCode });
    assert.deepEqual(output, { stdout, stderr });
    assert.deepEqual([...aliases], [["known", "echo known"], ...added]);
  });
}

test("alias help still enforces argument admission", async () => {
  const context = { args: ["--help"], signal: new AbortController().signal } as CommandContext;
  await assert.rejects(
    async () => createAliasCommand({ limits: { maxArgumentBytes: 5 } }).execute(context),
    /argument limit/,
  );
});
