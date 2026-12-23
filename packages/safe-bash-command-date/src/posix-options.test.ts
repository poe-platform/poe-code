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
    stderr: { async write(bytes) { assert.ok(bytes.length <= 16_384); stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const value of ["1", ""]) {
  test(`POSIXLY_CORRECT=${JSON.stringify(value)} ends date options at the first operand`, async () => {
    const env = { POSIXLY_CORRECT: value };
    for (const [args, operand] of [
      [["+%s", "-d", "@0"], "-d"], [["+%s", "--date=@0"], "--date=@0"],
      [["+%s", "--help"], "--help"], [["+%s", "-f", "-"], "-f"],
      [["+%s", "--reference=/stamp"], "--reference=/stamp"],
      [["-f", "-", "+%s", "-u"], "-u"], [["--reference=/stamp", "+%s", "-u"], "-u"],
      [["+%s", "--"], "--"], [["+%s.%N %z", "--utc", "-d", "@0"], "--utc"],
      [["+%s", "--file=-", "later"], "--file=-"], [["+", "extra", "later"], "extra"],
      [["+%s", "+%F"], "+%F"],
    ] as [string[], string][]) {
      assert.deepEqual(await run(args, env), {
        exitCode: 1, stdout: "",
        stderr: `date: extra operand '${operand}'\nTry 'date --help' for more information.\n`,
      }, args.join(" "));
    }
    assert.deepEqual(env, { POSIXLY_CORRECT: value });
  });
}

test("date permits option permutation only when POSIXLY_CORRECT is not owned", async () => {
  const inherited = Object.create({ get POSIXLY_CORRECT(): never { return assert.fail("inherited environment read"); } }) as Record<string, string>;
  for (const env of [{}, inherited]) {
    assert.deepEqual(await run(["+%s", "-d", "@0"], env), { exitCode: 0, stdout: "0\n", stderr: "" });
    assert.deepEqual(await run(["+%s.%N %z", "--utc", "-d", "@0"], env),
      { exitCode: 0, stdout: "0.000000000 +0000\n", stderr: "" });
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

test("date keeps clock operands distinct from extra operands after a format", async () => {
  for (const env of [{}, { POSIXLY_CORRECT: "1" }, { POSIXLY_CORRECT: "" }]) {
    assert.deepEqual(await run(["202402291020", "+%F"], env), {
      exitCode: 1, stdout: "", stderr: "date: expected +FORMAT; clock-setting operands are unsupported\n",
    });
    const args = ["-uj", "-f", "%F", "2024-02-29", "+%F"];
    const options = { clock: () => 0 };
    assert.deepEqual(await run(args, env, options), { exitCode: 0, stdout: "2024-02-29\n", stderr: "" });
    assert.deepEqual(await run([...args, "extra"], env, options), {
      exitCode: 1, stdout: "", stderr: "date: extra operand 'extra'\nTry 'date --help' for more information.\n",
    });
  }
});

test("date quotes extra operands and keeps large diagnostics in bounded writes", async () => {
  for (const [operand, quoted] of [["it's", `"it's"`], ["x".repeat(20_000), "'" + "x".repeat(20_000) + "'"]] as const) {
    assert.deepEqual(await run(["+%s", operand], { POSIXLY_CORRECT: "1" }), {
      exitCode: 1, stdout: "", stderr: `date: extra operand ${quoted}\nTry 'date --help' for more information.\n`,
    });
  }
});
