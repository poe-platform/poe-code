import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetconfCommand, type GetconfCommandsOptions } from "./index.js";

async function query(args: string[], options: GetconfCommandsOptions = {}) {
  const memory = createMemoryFuseFileSystem();
  const output = { stdout: "", stderr: "" };
  try {
    const result = await createGetconfCommand(options).execute({
      command: "getconf", args: createCommandArguments(args).args, cwd: "/", env: {},
      fs: new Proxy(memory, { get() { assert.fail("System constants must not access the filesystem"); } }),
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, ...output };
  } finally { await memory.destroy(); }
}

// POSIX.1-2017 limits.h, Maximum Values and Minimum Values (unconditional rows):
// https://pubs.opengroup.org/onlinepubs/9699919799/basedefs/limits.h.html
for (const [name, value] of Object.entries({
  _POSIX_CLOCKRES_MIN: 20000000,
  _POSIX_AIO_LISTIO_MAX: 2,
  _POSIX_AIO_MAX: 1,
  _POSIX_DELAYTIMER_MAX: 32,
  _POSIX_RE_DUP_MAX: 255,
  _POSIX_RTSIG_MAX: 8,
  _POSIX_SEM_NSEMS_MAX: 256,
  _POSIX_SEM_VALUE_MAX: 32767,
  _POSIX_SIGQUEUE_MAX: 32,
  _POSIX_SSIZE_MAX: 32767,
  _POSIX_STREAM_MAX: 8,
  _POSIX_SYMLINK_MAX: 255,
  _POSIX_THREAD_DESTRUCTOR_ITERATIONS: 4,
  _POSIX_THREAD_KEYS_MAX: 128,
  _POSIX_THREAD_THREADS_MAX: 64,
  _POSIX_TIMER_MAX: 32,
  _POSIX_TTY_NAME_MAX: 9,
  _POSIX2_BC_BASE_MAX: 99,
  _POSIX2_BC_DIM_MAX: 2048,
  _POSIX2_BC_SCALE_MAX: 99,
  _POSIX2_BC_STRING_MAX: 1000,
  _POSIX2_CHARCLASS_NAME_MAX: 14,
  _POSIX2_COLL_WEIGHTS_MAX: 2,
  _POSIX2_EXPR_NEST_MAX: 32,
  _POSIX2_RE_DUP_MAX: 255,
  _POSIX_ARG_MAX: 4096,
  _POSIX2_LINE_MAX: 2048,
})) {
  test(`getconf ${name} returns its portability bound without a pathname`, async () => {
    assert.deepEqual(await query([name]), { exitCode: 0, stdout: `${value}\n`, stderr: "" });
    assert.deepEqual(await query([name, "/missing"]), {
      exitCode: 1, stdout: "", stderr: `getconf: ${name} does not accept a pathname\n`,
    });
  });
}

// POSIX getconf OPERANDS explicitly requires these six compatibility spellings.
for (const [name, value] of Object.entries({
  BC_BASE_MAX: 99, BC_DIM_MAX: 2048, BC_SCALE_MAX: 99,
  BC_STRING_MAX: 1000, EXPR_NEST_MAX: 32, LINE_MAX: 2048,
})) {
  test(`getconf POSIX2_${name} aliases the portability bound, independently of ${name}`, async () => {
    const options = { variables: { [name]: 12345 } };
    for (const alias of [`_POSIX2_${name}`, `POSIX2_${name}`]) {
      assert.deepEqual(await query([alias], options), { exitCode: 0, stdout: `${value}\n`, stderr: "" });
      assert.deepEqual(await query([alias, "/missing"], options), {
        exitCode: 1, stdout: "", stderr: `getconf: ${alias} does not accept a pathname\n`,
      });
    }
    assert.deepEqual(await query([name], options), { exitCode: 0, stdout: "12345\n", stderr: "" });
    assert.deepEqual(await query([`POSIX2_${name}`], { variables: { [`_POSIX2_${name}`]: 42 } }), {
      exitCode: 0, stdout: "42\n", stderr: "",
    });
  });
}

test("getconf keeps regex operating limits separate from portability bounds", async () => {
  assert.deepEqual(await query(["RE_DUP_MAX"]), { exitCode: 0, stdout: "32767\n", stderr: "" });
  const options = { variables: { RE_DUP_MAX: 1024 } };
  assert.deepEqual(await query(["RE_DUP_MAX"], options), { exitCode: 0, stdout: "1024\n", stderr: "" });
  for (const name of ["_POSIX_RE_DUP_MAX", "_POSIX2_RE_DUP_MAX"]) {
    assert.deepEqual(await query([name], options), { exitCode: 0, stdout: "255\n", stderr: "" });
  }
  assert.deepEqual(await query(["_POSIX_UNKNOWN_LIMIT"]), {
    exitCode: 2, stdout: "", stderr: "getconf: Unrecognized variable `_POSIX_UNKNOWN_LIMIT'\n",
  });
});
