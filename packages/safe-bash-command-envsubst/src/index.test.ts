import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, createCommandArguments, setEnvironmentValue, shellValueFromBytes, writeText } from "safe-bash-contracts";
import { createEnvsubstCommand, type EnvsubstCommandsOptions } from "./index.js";

async function runEnvsubst(args: string[], input: string, env: Record<string, string>, options: EnvsubstCommandsOptions = {}) {
  const stdinPipe = createBytePipe();
  await writeText(stdinPipe.writable, input);
  await stdinPipe.close();
  const stdoutPipe = createBytePipe();
  const stderrPipe = createBytePipe();
  const cmd = createEnvsubstCommand(options);
  const res = await cmd.execute({
    command: "envsubst",
    args: createCommandArguments(args).args,
    cwd: "/",
    env,
    fs: createMemoryFuseFileSystem(),
    stdin: stdinPipe.readable,
    stdout: stdoutPipe.writable,
    stderr: stderrPipe.writable,
    signal: new AbortController().signal,
  });
  await stdoutPipe.close();
  await stderrPipe.close();
  const chunks: Uint8Array[] = [];
  for await (const c of stdoutPipe.readable) chunks.push(c);
  const stdoutBytes = Buffer.concat(chunks);
  return { exitCode: res.exitCode, stdout: stdoutBytes.toString("utf8"), stdoutBytes };
}

test("envsubst measures replacement output in original bytes", async () => {
  const env: Record<string, string> = {};
  setEnvironmentValue(env, "A", shellValueFromBytes(Uint8Array.of(255)));
  const result = await runEnvsubst([], "[$A]", env, { maxOutputBytes: 3 });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(new Uint8Array(result.stdoutBytes), Uint8Array.of(91, 255, 93));
  const limited = await runEnvsubst([], "[$A]", env, { maxOutputBytes: 2 });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdoutBytes.byteLength, 0);
});

test("envsubst substitutes variables, restricts via SHELL-FORMAT, and supports -v", async () => {
  const r1 = await runEnvsubst([], "Hello $USER, ${GREETING} ($1 $${NONE:-x})!\n", { USER: "alice", GREETING: "welcome" });
  assert.equal(r1.exitCode, 0);
  assert.equal(r1.stdout, "Hello alice, welcome ($1 $${NONE:-x})!\n");

  const r2 = await runEnvsubst(["$USER"], "Hello $USER, ${GREETING}!\n", { USER: "alice", GREETING: "welcome" });
  assert.equal(r2.stdout, "Hello alice, ${GREETING}!\n");

  const r3 = await runEnvsubst(["-v", "$FOO and ${BAR} and $FOO"], "", {});
  assert.equal(r3.stdout, "FOO\nBAR\nFOO\n");
});

for (const args of [["-"], ["--", "-"], ["-v", "-"], ["--variables", "-"], ["-v", "--", "-"]]) {
  test(`envsubst ${args.join(" ")} treats a lone dash as a format operand`, async () => {
    const result = await runEnvsubst(args, "$A", { A: "blue" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, args.includes("-v") || args.includes("--variables") ? "" : "$A");
  });
}

for (const option of ["-x", "--invalid"]) {
  test(`envsubst still rejects ${option}`, async () => {
    const result = await runEnvsubst([option], "$A", { A: "blue" });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  });
}

// GNU gettext-runtime 0.21: version wins over help; unknown letters still fail.
for (const [args, equivalent] of [
  [["-vv", "$A ${B} $A"], ["-v", "-v", "$A ${B} $A"]],
  [["-vvv", "$A"], ["-v", "$A"]],
  [["-vh"], ["--help"]],
  [["-hV"], ["--version"]],
  [["-Vh"], ["--version"]],
  [["-vVh"], ["--version"]],
  [["-h", "-V"], ["--version"]],
  [["-vv", "--", "-$A"], ["-v", "--", "-$A"]],
  [["--", "-vv"], ["--", "-vv"]],
]) {
  test(`envsubst grouped options: ${args!.join(" ")}`, async () => {
    const expected = await runEnvsubst(equivalent!, "input $A", { A: "value" });
    assert.equal(expected.exitCode, 0);
    assert.deepEqual(await runEnvsubst(args!, "input $A", { A: "value" }), expected);
  });
}

for (const option of ["-vx", "-xv", "-hx", "-Vx", "-xV", "-vhx"]) {
  test(`envsubst rejects unknown letters in ${option}`, async () => {
    assert.deepEqual(await runEnvsubst([option, "$A"], "", {}), { exitCode: 1, stdout: "", stdoutBytes: Buffer.alloc(0) });
  });
}

for (const posix of [undefined, "", "1"]) {
  test(`envsubst option ordering with POSIXLY_CORRECT=${JSON.stringify(posix)}`, async () => {
    const env = posix === undefined ? {} : { POSIXLY_CORRECT: posix };
    for (const flag of ["-v", "--variables"]) {
      assert.deepEqual(await runEnvsubst(["$A", flag], "[$A]", env), posix === undefined
        ? { exitCode: 0, stdout: "A\n", stdoutBytes: Buffer.from("A\n") }
        : { exitCode: 1, stdout: "", stdoutBytes: Buffer.alloc(0) });
      assert.deepEqual(await runEnvsubst([flag, "$A"], "[$A]", env), { exitCode: 0, stdout: "A\n", stdoutBytes: Buffer.from("A\n") });
    }
    assert.deepEqual(await runEnvsubst(["--", "$A", "-v"], "[$A]", env), {
      exitCode: 1, stdout: "", stdoutBytes: Buffer.alloc(0),
    });
  });
}

for (const option of ["--variables", "--version", "--help"]) {
  const minimumLength = option === "--help" ? 3 : 4;
  for (let length = minimumLength; length < option.length; length++) {
    const prefix = option.slice(0, length);
    test(`envsubst accepts unique long-option prefix ${prefix}`, async () => {
      const result = await runEnvsubst([prefix, "$A ${B} $A"], "", {});
      const full = await runEnvsubst([option, "$A ${B} $A"], "", {});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(result, full);
      if (option === "--variables") assert.equal(result.stdout, "A\nB\nA\n");
    });
  }
}

for (const option of ["--v", "--unknown", "--variables-extra", "--var=value", "--ver=value", "--he=value"]) {
  test(`envsubst rejects ambiguous or invalid option ${option}`, async () => {
    const result = await runEnvsubst([option, "$A"], "", {});
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
  });
}

test("envsubst treats prefixes after -- as operands", async () => {
  const result = await runEnvsubst(["--", "--var $A"], "$A $B", { A: "a", B: "b" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "a $B");
});
