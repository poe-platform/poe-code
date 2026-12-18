import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createGetconfCommand } from "./index.js";

async function query(args: string[]) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "getconf", args: createCommandArguments(args).args, cwd: "/", env: {},
    signal: new AbortController().signal,
    get fs(): never { return assert.fail("byte limits must not access the filesystem"); },
    get stdin(): never { return assert.fail("byte limits must not read stdin"); },
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  };
  const result = await createGetconfCommand().execute(context);
  return { ...result, ...output };
}

// POSIX.1-2017 limits.h Numerical Limits specifies these exact byte values:
// https://pubs.opengroup.org/onlinepubs/9699919799/basedefs/limits.h.html#tag_13_23_03_06
for (const [name, value] of Object.entries({ SCHAR_MAX: 127, SCHAR_MIN: -128, UCHAR_MAX: 255, CHAR_BIT: 8 })) {
  test(`getconf ${name} returns its fixed byte limit without filesystem access`, async () => {
    assert.deepEqual(await query([name]), { exitCode: 0, stdout: `${value}\n`, stderr: "" });
    assert.deepEqual(await query([name, "/missing"]), {
      exitCode: 1, stdout: "", stderr: `getconf: ${name} does not accept a pathname\n`,
    });
  });
}
