import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetconfCommand, type GetconfCommandsOptions } from "./index.js";

async function query(args: string[], options: GetconfCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  const output = { stdout: "", stderr: "" };
  try {
    const result = await createGetconfCommand(options).execute({
      command: "getconf", args: createCommandArguments(args).args, cwd: "/", env: {},
      fs: { ...fs, async getattr(): Promise<never> { assert.fail("system profiles must not stat a pathname"); } },
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
    });
    return { exitCode: result.exitCode, ...output };
  } finally { await fs.destroy(); }
}

// POSIX.1-2017 sysconf and glibc 2.39 getconf name these supported
// LP64 profiles with a leading underscore.
for (const name of ["POSIX_V7_LP64_OFF64", "POSIX_V6_LP64_OFF64", "XBS5_LP64_OFF64"]) {
  test(`getconf resolves _${name} to the configured LP64 profile`, async () => {
    for (const value of [undefined, 17]) {
      const options = value === undefined ? {} : { variables: { [name]: value } };
      const expected = { exitCode: 0, stdout: `${value ?? 1}\n`, stderr: "" };
      assert.deepEqual(await query([name], options), expected);
      assert.deepEqual(await query([`_${name}`], options), expected);
    }
    assert.deepEqual(await query([`_${name}`], { variables: { [name]: 17, [`_${name}`]: 23 } }), {
      exitCode: 0, stdout: "23\n", stderr: "",
    });
  });

  test(`getconf rejects pathnames for both spellings of ${name} without stat`, async () => {
    for (const variable of [name, `_${name}`]) {
      assert.deepEqual(await query([variable, "/missing"]), {
        exitCode: 1, stdout: "", stderr: `getconf: ${variable} does not accept a pathname\n`,
      });
    }
  });
}

test("getconf does not infer support for other ABI profiles", async () => {
  for (const prefix of ["POSIX_V7", "POSIX_V6", "XBS5"]) {
    for (const model of ["ILP32_OFF32", "ILP32_OFFBIG", "LPBIG_OFFBIG"]) {
      for (const name of [`${prefix}_${model}`, `_${prefix}_${model}`]) {
        assert.deepEqual(await query([name]), {
          exitCode: 2, stdout: "", stderr: `getconf: Unrecognized variable \`${name}'\n`,
        });
      }
    }
  }
});
