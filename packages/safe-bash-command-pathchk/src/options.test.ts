import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPathchkCommand } from "./index.js";

// GNU coreutils 9.7 pathchk.c uses getopt_long with "+pP": the first
// operand ends option parsing, and unique long-option prefixes are accepted.
for (const args of [
  ["name with space", "-p"],
  ["valid", "--help"],
  ["valid", "--version"],
  ["valid", "--unknown"],
  ["-", "--help"],
  ["--", "--help"],
  ["-p", "valid", "--help"],
  ["--port", "valid"],
  ["--por", "valid"],
  ["--po", "valid"],
  ["--p", "valid"],
  ["--portability", "valid"],
  ["-pP", "valid"],
]) {
  test(`pathchk accepts ${JSON.stringify(args)}`, async () => {
    assert.deepEqual(await run(args), { exitCode: 0, stdout: "", stderr: "" });
  });
}

for (const option of ["-p", "--portability", "--port", "--p"]) {
  test(`pathchk applies ${option} before operands`, async () => {
    assert.deepEqual(await run([option, "name with space"]), {
      exitCode: 1, stdout: "",
      stderr: "pathchk: non-portable character ' ' in file name 'name with space'\n",
    });
  });
}

for (const option of ["--portability", "--port", "--p", "-P"]) {
  test(`pathchk retains leading-dash checks with ${option}`, async () => {
    assert.deepEqual(await run([option, "valid", "--help"]), {
      exitCode: 1, stdout: "",
      stderr: "pathchk: leading '-' in a component of file name '--help'\n",
    });
  });
}

for (const [option, full] of [["--h", "--help"], ["--v", "--version"]]) {
  test(`pathchk accepts ${option} before operands`, async () => {
    const expected = await run([full!]);
    assert.equal(expected.exitCode, 0);
    assert.notEqual(expected.stdout, "");
    assert.equal(expected.stderr, "");
    assert.deepEqual(await run([option!]), expected);
  });
}

test("pathchk rejects unknown options before operands", async () => {
  assert.deepEqual(await run(["--unknown", "valid"]), {
    exitCode: 1, stdout: "", stderr: "pathchk: unrecognized option '--unknown'\nTry 'pathchk --help' for more information.\n",
  });
});

// Recorded GNU coreutils 9.4 and 9.12 diagnostics use the canonical option name.
for (const [arg, option] of [
  ["--port=1", "--portability"],
  ["--p=1", "--portability"],
  ["--porta=", "--portability"],
  ["--help=1", "--help"],
  ["--h=1", "--help"],
  ["--version=1", "--version"],
  ["--v=1", "--version"],
] as const) {
  test(`pathchk rejects an attached value for ${arg}`, async () => {
    assert.deepEqual(await run([arg, "abc"]), {
      exitCode: 1, stdout: "",
      stderr: `pathchk: option '${option}' doesn't allow an argument\nTry 'pathchk --help' for more information.\n`,
    });
    for (const args of [["abc", arg], ["--", arg]]) {
      assert.deepEqual(await run(args), { exitCode: 0, stdout: "", stderr: "" });
    }
  });
}

for (const arg of ["--unknown=1", "--portabilityx=1", "--=1"]) {
  test(`pathchk keeps ${arg} unrecognized`, async () => {
    assert.deepEqual(await run([arg, "abc"]), {
      exitCode: 1, stdout: "",
      stderr: `pathchk: unrecognized option '${arg}'\nTry 'pathchk --help' for more information.\n`,
    });
  });
}

for (const env of [{}, { POSIXLY_CORRECT: "1" }]) {
  test(`pathchk diagnoses forbidden portability arguments with env ${JSON.stringify(env)}`, async () => {
    // Recorded GNU coreutils 9.7 and 9.10 diagnostic, including the help hint.
    for (const value of ["1", ""]) {
      assert.deepEqual(await run([`--portability=${value}`, "a"], env), {
        exitCode: 1, stdout: "",
        stderr: "pathchk: option '--portability' doesn't allow an argument\nTry 'pathchk --help' for more information.\n",
      });
    }
    assert.deepEqual(await run(["--portability", "a"], env), { exitCode: 0, stdout: "", stderr: "" });
    for (const args of [["a", "--portability=1"], ["--", "--portability=1"]]) {
      assert.deepEqual(await run(args, env), { exitCode: 0, stdout: "", stderr: "" });
    }
  });
}

async function run(args: string[], env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  const output = { stdout: "", stderr: "" };
  await writeFuseFile(fs, "/valid", new TextEncoder().encode("unchanged"));
  try {
    const result = await createPathchkCommand().execute({
      command: "pathchk", args, cwd: "/", env, fs,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/valid")), "unchanged");
    return { ...result, ...output };
  } finally { await fs.destroy(); }
}
