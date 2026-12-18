import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createGetconfCommand, type GetconfCommandsOptions } from "./index.js";

async function query(args: string[], options: GetconfCommandsOptions = {}) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "getconf", args: createCommandArguments(args).args, cwd: "/", env: {},
    signal: new AbortController().signal,
    get fs(): never { return assert.fail("system variables must not access the filesystem"); },
    get stdin(): never { return assert.fail("system variables must not read stdin"); },
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  };
  const result = await createGetconfCommand(options).execute(context);
  return { ...result, ...output };
}

// GNU libc 2.39 posix/getconf.c maps both names to _SC_LOGIN_NAME_MAX.
test("getconf LOGNAME_MAX shares the default and configured LOGIN_NAME_MAX value", async () => {
  for (const options of [{}, { variables: { LOGIN_NAME_MAX: 17 } }]) {
    const expected = await query(["LOGIN_NAME_MAX"], options);
    assert.deepEqual(expected, {
      exitCode: 0, stdout: `${options.variables ? 17 : 256}\n`, stderr: "",
    });
    assert.deepEqual(await query(["LOGNAME_MAX"], options), expected);
  }
});

test("getconf login name limits reject pathnames without filesystem access", async () => {
  for (const name of ["LOGIN_NAME_MAX", "LOGNAME_MAX"]) {
    assert.deepEqual(await query([name, "/missing"]), {
      exitCode: 1, stdout: "", stderr: `getconf: ${name} does not accept a pathname\n`,
    });
  }
});

test("getconf rejects unknown LOGNAME_MAX suffixes", async () => {
  assert.deepEqual(await query(["LOGNAME_MAX_suffix"]), {
    exitCode: 2, stdout: "", stderr: "getconf: Unrecognized variable `LOGNAME_MAX_suffix'\n",
  });
});
