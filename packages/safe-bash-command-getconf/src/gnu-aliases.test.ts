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

// GNU libc 2.39 posix/getconf.c accepts these _POSIX_ entries with
// the prefix removed. Values come from the existing virtual profile.
for (const [alias, canonical, defaultValue] of [
  ["VERSION", "_POSIX_VERSION", "200809"],
  ["V6_LP64_OFF64", "POSIX_V6_LP64_OFF64", "1"],
  ["V7_LP64_OFF64", "POSIX_V7_LP64_OFF64", "1"],
] as const) {
  test(`getconf ${alias} shares the default and configured ${canonical} value`, async () => {
    for (const value of [undefined, 17] as const) {
      const options = value === undefined ? {} : { variables: { [canonical]: value } };
      const expected = { exitCode: 0, stdout: `${value ?? defaultValue}\n`, stderr: "" };
      assert.deepEqual(await query([canonical], options), expected);
      assert.deepEqual(await query([alias], options), expected);
    }
    assert.deepEqual(await query([alias], { variables: { [canonical]: 17, [alias]: 23 } }), {
      exitCode: 0, stdout: "23\n", stderr: "",
    });
  });

  test(`getconf ${alias} rejects pathnames and unknown suffixes without filesystem access`, async () => {
    for (const name of [alias, canonical] as const) {
      assert.deepEqual(await query([name, "/missing"]), {
        exitCode: 1, stdout: "", stderr: `getconf: ${name} does not accept a pathname\n`,
      });
    }
    assert.deepEqual(await query([`${alias}_UNKNOWN`]), {
      exitCode: 2, stdout: "", stderr: `getconf: Unrecognized variable \`${alias}_UNKNOWN'\n`,
    });
  });

  test(`getconf ${alias} retains finite argument admission`, async () => {
    assert.deepEqual(await query([alias], { limits: { maxArgumentBytes: alias.length } }), {
      exitCode: 0, stdout: `${defaultValue}\n`, stderr: "",
    });
    assert.deepEqual(await query([alias], { limits: { maxArgumentBytes: alias.length - 1 } }), {
      exitCode: 1, stdout: "", stderr: "getconf: argument budget exceeded\n",
    });
  });
}
