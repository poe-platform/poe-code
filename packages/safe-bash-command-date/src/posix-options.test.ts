import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { evalSyncDate } from "./date.js";
import { createDateCommand, type DateCommandsOptions } from "./index.js";

async function run(args: string[], env: Record<string, string>, options: DateCommandsOptions = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createDateCommand({ clock() { assert.fail("unexpected clock read"); }, ...options }).execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env,
    fs: { ...createMemoryFuseFileSystem(), async lookup() { assert.fail("unexpected file lookup"); } },
    stdin: { [Symbol.asyncIterator]() { assert.fail("unexpected stdin read"); } },
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const value of ["1", ""]) {
  test(`POSIXLY_CORRECT=${JSON.stringify(value)} ends date options at the first operand`, async () => {
    const env = { POSIXLY_CORRECT: value };
    for (const args of [
      ["+%s", "-d", "@0"], ["+%s", "--date=@0"], ["+%s", "--help"],
      ["+%s", "-f", "-"], ["+%s", "--reference=/stamp"],
      ["-f", "-", "+%s", "-u"], ["--reference=/stamp", "+%s", "-u"],
      ["+%s", "--"],
    ]) {
      const result = await run(args, env);
      assert.equal(result.exitCode, 1, args.join(" "));
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.startsWith("date: expected +FORMAT;"), result.stderr);
    }
    assert.deepEqual(env, { POSIXLY_CORRECT: value });
  });
}

test("date permits option permutation only when POSIXLY_CORRECT is not owned", async () => {
  const inherited = Object.create({ get POSIXLY_CORRECT(): never { return assert.fail("inherited environment read"); } }) as Record<string, string>;
  for (const env of [{}, inherited]) {
    assert.deepEqual(await run(["+%s", "-d", "@0"], env), { exitCode: 0, stdout: "0\n", stderr: "" });
    assert.equal(Object.hasOwn(env, "POSIXLY_CORRECT"), false);
  }
});

test("leading date options and explicit -- retain their behavior", async () => {
  for (const env of [{}, { POSIXLY_CORRECT: "1" }, { POSIXLY_CORRECT: "" }]) {
    for (const args of [["-d", "@0", "+%s"], ["-d", "@0", "--", "+%s"]]) {
      assert.deepEqual(await run(args, env), { exitCode: 0, stdout: "0\n", stderr: "" });
    }
    assert.equal((await run(["--", "+%s", "-d", "@0"], env)).exitCode, 1);
  }
});

test("sync date declines environment-dependent option order before reading inputs", () => {
  let clockReads = 0, fileReads = 0;
  const command = createDateCommand({ clock() { clockReads++; return 0; } });
  for (const args of [["+%s", "-d", "@0"], ["+%s", "-f", "dates"], ["+%s", "--"]]) {
    assert.equal(evalSyncDate(args, undefined, command.execute, () => { fileReads++; return new TextEncoder().encode("@0\n"); }), undefined);
  }
  assert.equal(clockReads, 0);
  assert.equal(fileReads, 0);
  assert.equal(evalSyncDate(["-d", "@0", "--", "+%s"], undefined, command.execute), "0\n");
});

test("POSIX option parsing preserves argument and output limits", async () => {
  const args = ["-d", "@0", "+%s"];
  const env = { POSIXLY_CORRECT: "" };
  for (const limits of [{ maxArguments: 2 }, { maxArgumentBytes: 6 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(run(args, env, { limits }), { code: "EFBIG" });
  }
  assert.deepEqual(await run(args, env, { limits: { maxArguments: 3, maxArgumentBytes: 7, maxOutputBytes: 2 } }),
    { exitCode: 0, stdout: "0\n", stderr: "" });
});
