import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, type CommandContext } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

async function run(args: string[], overrides: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createXxdCommand().execute({
    command: "xxd", args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () { yield Buffer.from("41"); })(),
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    ...overrides,
  });
  return { ...result, stdout, stderr };
}

// Vim xxd 2026-06-16: usage=1, input=2, output=3, seek=4.
for (const args of [["-Z"], ["-c"], ["a", "b", "c"]]) {
  test(`usage status: ${args.join(" ")}`, async () => {
    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("xxd: "));
  });
}
for (const reverse of [false, true]) {
  const flags = reverse ? ["-r", "-p"] : ["-p"];
  for (const code of ["ENOENT", "EACCES", "EIO"] as const) {
    test(`input ${code}, reverse=${reverse}`, async () => {
      const result = await run(flags, { stdin: { async *[Symbol.asyncIterator]() { yield await Promise.reject<Uint8Array>(new FsError(code)); } } });
      assert.deepEqual(result, { exitCode: 2, stdout: "", stderr: `xxd: ${new FsError(code).message}\n` });
    });
  }
  for (const sync of [false, true]) {
    test(`output write failure, reverse=${reverse}, sync=${sync}`, async () => {
      const failure = new FsError("EIO");
      const sink = { async write() { throw failure; }, ...(sync ? { writeSync() { throw failure; } } : {}) };
      assert.deepEqual(await run(flags, { stdout: sink }), { exitCode: 3, stdout: "", stderr: `xxd: ${failure.message}\n` });
    });
  }
  test(`output open failure preserves input, reverse=${reverse}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("41"));
    const result = await run([...flags, "/input", "/missing/output"], { fs });
    assert.equal(result.exitCode, 3);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("xxd: "));
    assert.deepEqual(await readFuseFile(fs, "/input"), Uint8Array.of(52, 49));
  });
}
test("success and missing input keep their statuses", async () => {
  assert.deepEqual(await run(["-r", "-p"]), { exitCode: 0, stdout: "A", stderr: "" });
  assert.equal((await run(["/missing"])).exitCode, 2);
});

for (const reverse of [false, true]) {
  for (const operation of ["write", "release"] as const) {
    test(`outfile ${operation} failure, reverse=${reverse}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/output", Uint8Array.of(90));
      const failure = new FsError("EIO");
      fs[operation] = async () => { throw failure; };
      const result = await run([...(reverse ? ["-r", "-p"] : ["-p"]), "-", "/output"], { fs });
      assert.deepEqual(result, { exitCode: 3, stdout: "", stderr: `xxd: ${failure.message}\n` });
    });
  }
}
for (const name of ["AbortError", "BudgetExceededError"]) {
  test(`output preserves ${name}`, async () => {
    const failure = Object.assign(new Error(name), { name });
    await assert.rejects(run(["-p"], { stdout: { async write() { throw failure; } } }), error => error === failure);
  });
}
