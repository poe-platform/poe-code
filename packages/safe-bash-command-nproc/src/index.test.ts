import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createNprocCommand, type NprocCommandsOptions } from "./index.js";

async function runNproc(args: string[], env: Record<string, string> = {}, options: NprocCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  const stdoutPipe = createBytePipe();
  const stderrPipe = createBytePipe();
  const cmd = createNprocCommand(options);
  const result = await cmd.execute({
    command: "nproc",
    args: createCommandArguments(args).args,
    cwd: "/",
    env,
    fs,
    stdin: createBytePipe().readable,
    stdout: stdoutPipe.writable,
    stderr: stderrPipe.writable,
    signal: new AbortController().signal,
  });
  await stdoutPipe.close();
  await stderrPipe.close();
  const readAll = async (src: typeof stdoutPipe.readable) => {
    const chunks: Uint8Array[] = [];
    for await (const c of src) chunks.push(c);
    return Buffer.concat(chunks).toString("utf8");
  };
  return {
    exitCode: result.exitCode,
    stdout: await readAll(stdoutPipe.readable),
    stderr: await readAll(stderrPipe.readable),
  };
}

test("nproc default, --all, --ignore, and OMP env vars", async () => {
  assert.equal((await runNproc([])).stdout, "4\n");
  assert.equal((await runNproc(["--ignore=1"])).stdout, "3\n");
  assert.equal((await runNproc(["--ignore=10"])).stdout, "1\n");
  assert.equal((await runNproc([], { OMP_NUM_THREADS: "8" })).stdout, "8\n");
  assert.equal((await runNproc([], { OMP_NUM_THREADS: "8", OMP_THREAD_LIMIT: "6" })).stdout, "6\n");
  assert.equal((await runNproc(["--all"], { OMP_NUM_THREADS: "8" })).stdout, "4\n");
  assert.equal((await runNproc(["--ignore=abc"])).exitCode, 1);
  assert.match((await runNproc(["--version"])).stdout, /Sandbox VFS-ish\/GNU/);
});

// GNU coreutils 9.7 accepts unique long-option prefixes and permutes options
// before operands by default. Processor counts and informational text remain
// those of the sandbox profile.
test("nproc accepts unique long-option prefixes", async () => {
  for (const [args, stdout] of [
    [["--a"], "4\n"],
    [["--al"], "4\n"],
    [["--all"], "4\n"],
    [["--a", "--i=2"], "2\n"],
    [["--ign", "2"], "6\n"],
  ] as const) {
    assert.deepEqual(await runNproc([...args], { OMP_NUM_THREADS: "8" }), {
      exitCode: 0, stdout, stderr: "",
    });
  }
  for (const [prefix, full] of [["--h", "--help"], ["--v", "--version"]] as const) {
    const expected = await runNproc([full]);
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    assert.ok(expected.stdout.length > 0);
    assert.deepEqual(await runNproc([prefix]), expected);
  }
});

test("nproc processes options after operands before reporting extra operands", async () => {
  for (const option of ["--help", "--h", "--version", "--v"]) {
    assert.deepEqual(await runNproc(["operand", option]), await runNproc([option]));
  }
  assert.deepEqual(await runNproc(["first", "--all", "second"]), {
    exitCode: 1, stdout: "", stderr: "nproc: extra operand 'first'\n",
  });
  assert.deepEqual(await runNproc(["operand", "--unknown"]), {
    exitCode: 1, stdout: "", stderr: "nproc: unrecognized option '--unknown'\n",
  });
});

test("nproc preserves option terminators and POSIX operand ordering", async () => {
  for (const [args, env, operand] of [
    [["--", "--help"], {}, "--help"],
    [["operand", "--", "--help"], {}, "operand"],
    [["operand", "--help"], { POSIXLY_CORRECT: "" }, "operand"],
    [["-"], {}, "-"],
  ] as const) {
    assert.deepEqual(await runNproc([...args], env), {
      exitCode: 1, stdout: "", stderr: `nproc: extra operand '${operand}'\n`,
    });
  }
  assert.deepEqual(await runNproc(["-", "--help"]), await runNproc(["--help"]));
});

test("nproc validates abbreviated option arguments", async () => {
  for (const [args, stderr] of [
    [["--i"], "nproc: option '--i' requires an argument\n"],
    [["--ign=bad"], "nproc: invalid number: 'bad'\n"],
    [["--i", "--help"], "nproc: invalid number: '--help'\n"],
    [["--a=1"], "nproc: option '--a' doesn't allow an argument\n"],
    [["--help=yes"], "nproc: option '--help' doesn't allow an argument\n"],
    [["--=1"], "nproc: unrecognized option '--=1'\n"],
    [["--alll"], "nproc: unrecognized option '--alll'\n"],
  ] as const) {
    assert.deepEqual(await runNproc([...args]), { exitCode: 1, stdout: "", stderr });
  }
});

test("nproc checks the argument budget before informational options", async () => {
  assert.deepEqual(await runNproc(["operand", "--h"], {}, { limits: { maxArgumentBytes: 9 } }), {
    exitCode: 1, stdout: "", stderr: "nproc: argument budget exceeded\n",
  });
});
