import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, InputByteBudget, type CommandContext } from "safe-bash-contracts";
import { createQrencodeCommand } from "./index.js";

const bytes = new TextEncoder().encode("HELLO");
const original = new TextEncoder().encode("original");

async function fixture(source: "file" | "stdin" | "operand", inputBudget?: CommandContext["inputBudget"]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes);
  await writeFuseFile(fs, "/out", original);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: "qrencode",
    args: createCommandArguments([
      "-t", "PNG", "-s", "4", "-l", "L", "-v", "0", "-o", "out",
      ...(source === "file" ? ["-r", "input"] : source === "operand" ? ["HELLO"] : [])
    ]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { yield bytes.subarray(0, 2); yield bytes.subarray(2); })(),
    stdout: { async write(chunk) { stdout.push(chunk); } },
    stderr: { async write(chunk) { stderr.push(chunk); } },
    ...(inputBudget ? { inputBudget } : {})
  };
  return { context, stdout, stderr };
}

for (const source of ["file", "stdin"] as const) {
  for (const maximum of [1, 4, 5]) {
    test(`${source} honors inherited ${maximum}-byte input budget before publishing`, async () => {
      const sentinel = new Error("owner refused input");
      const totals: number[] = [];
      const { context, stdout } = await fixture(source, {
        maxBytes: maximum,
        check(total) { totals.push(total); if (total > maximum) throw sentinel; }
      });
      if (maximum < bytes.length) {
        await assert.rejects(async () => createQrencodeCommand().execute(context), error => error === sentinel);
        assert.deepEqual(await readFuseFile(context.fs, "/out"), original);
        assert.ok(totals.at(-1)! > maximum);
      } else {
        assert.equal((await createQrencodeCommand().execute(context)).exitCode, 0);
        assert.equal(totals.at(-1), bytes.length);
        assert.deepEqual((await readFuseFile(context.fs, "/out")).subarray(0, 8),
          Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
      }
      assert.deepEqual(stdout, []);
    });
  }

  test(`${source} preserves an owner refusal below its advertised ceiling`, async () => {
    const sentinel = new Error("owner refused admission");
    const { context, stdout } = await fixture(source, {
      maxBytes: 100, check() { throw sentinel; }
    });
    await assert.rejects(async () => createQrencodeCommand().execute(context), error => error === sentinel);
    assert.deepEqual(await readFuseFile(context.fs, "/out"), original);
    assert.deepEqual(stdout, []);
  });

  test(`${source} is not double charged when the caller already accounts for reads`, async () => {
    const totals: number[] = [];
    const { context } = await fixture(source, {
      maxBytes: 5,
      check(total) { totals.push(total); assert.ok(total <= 5); }
    });
    const result = await new InputByteBudget(5, context.inputBudget).run(context,
      async limited => createQrencodeCommand().execute(limited));
    assert.equal(result.exitCode, 0);
    assert.equal(totals.at(-1), 5);
  });

  for (const maximum of [4, 5]) {
    test(`${source} retains the local ${maximum}-byte limit`, async () => {
      const { context } = await fixture(source, { maxBytes: 100, check() {} });
      const result = await createQrencodeCommand({ limits: { maxInputBytes: maximum } }).execute(context);
      assert.equal(result.exitCode, maximum === 5 ? 0 : 1);
      if (maximum === 4) assert.deepEqual(await readFuseFile(context.fs, "/out"), original);
    });
  }
}

test("argument payloads remain separate from file and stdin accounting", async () => {
  const { context } = await fixture("operand", {
    maxBytes: 1, check() { assert.fail("argument bytes must not be charged as input reads"); }
  });
  assert.equal((await createQrencodeCommand().execute(context)).exitCode, 0);
});
