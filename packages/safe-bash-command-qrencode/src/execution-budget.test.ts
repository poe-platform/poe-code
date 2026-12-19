import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createQrencodeCommand } from "./index.js";
import { QrEncodingError } from "./encoder.js";

const original = new TextEncoder().encode("original");

async function fixture(source: "file" | "stdin" | "operand", extra: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("HELLO"));
  await writeFuseFile(fs, "/out", original);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: "qrencode",
    args: createCommandArguments([
      "-t", "PNG", "-s", "4", "-l", "L", "-v", "0", "-o", "out",
      ...(source === "file" ? ["-r", "input"] : source === "operand" ? ["HELLO"] : [])
    ]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource("HELLO"),
    stdout: { async write(chunk) { stdout.push(chunk); } },
    stderr: { async write(chunk) { stderr.push(chunk); } },
    ...extra
  };
  return { context, stdout, stderr };
}

for (const source of ["file", "stdin", "operand"] as const) {
  for (const refusal of [1, 8]) {
    test(`${source} propagates execution budget refusal ${refusal} without publishing`, async () => {
      const reason = new Error("owner refused execution");
      let checks = 0, reserved = 0;
      const { context, stdout, stderr } = await fixture(source, {
        checkBudget() { if (++checks === refusal) throw reason; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      await assert.rejects(async () => createQrencodeCommand().execute(context), error => error === reason);
      assert.equal(checks, refusal);
      assert.equal(reserved, 0);
      assert.deepEqual(await readFuseFile(context.fs, "/out"), original);
      assert.deepEqual(stdout, []);
      assert.deepEqual(stderr, []);
    });
  }
}

for (const type of ["PNG", "PNG32", "XPM", "SVG", "EPS", "ASCII", "ANSI", "UTF8"]) {
  test(`${type} checks the owner during rendering and preserves the destination`, async () => {
    const reason = new Error("owner refused rendering");
    let reservations = 0, renderChecks = 0, reserved = 0;
    const { context, stdout, stderr } = await fixture("operand", {
      args: createCommandArguments(["-t", type, "-o", "out", "HELLO"]).args,
      memoryBudget: {
        reserve(bytes) {
          reservations++;
          reserved += bytes;
          return () => { reserved -= bytes; };
        }
      },
      checkBudget() { if (reservations === 2 && ++renderChecks === 3) throw reason; }
    });
    await assert.rejects(async () => createQrencodeCommand().execute(context), error => error === reason);
    assert.equal(renderChecks, 3);
    assert.equal(reserved, 0);
    assert.deepEqual(await readFuseFile(context.fs, "/out"), original);
    assert.deepEqual(stdout, []);
    assert.deepEqual(stderr, []);
  });
}

for (const destination of ["out", "-"]) {
  test(`checks the owner immediately before publishing to ${destination}`, async () => {
    let checks = 0;
    const args = createCommandArguments(["-t", "PNG", "-o", destination, "HELLO"]).args;
    const allowed = await fixture("operand", { args, checkBudget() { checks++; } });
    assert.equal((await createQrencodeCommand().execute(allowed.context)).exitCode, 0);
    assert.ok(checks > 3);
    const expected = destination === "out" ? await readFuseFile(allowed.context.fs, "/out") : allowed.stdout[0]!;
    assert.deepEqual(expected.subarray(0, 8), Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
    const reason = { stopped: "before publication" };
    const denied = await fixture("operand", { args, checkBudget() { if (--checks === 0) throw reason; } });
    await assert.rejects(async () => createQrencodeCommand().execute(denied.context), error => error === reason);
    assert.equal(checks, 0);
    assert.deepEqual(await readFuseFile(denied.context.fs, "/out"), original);
    assert.deepEqual(denied.stdout, []);
    assert.deepEqual(denied.stderr, []);
  });
}

for (const reason of [new Error("owner refused structured work"), new QrEncodingError("owner refusal is not a capacity error")]) {
  test(`structured append preserves ${reason.message}`, async () => {
    let checks = 0;
    const { context, stdout, stderr } = await fixture("operand", {
      args: createCommandArguments(["-S", "-v", "1", "-8", "-t", "SVG", "-o", "out", "x".repeat(40)]).args,
      checkBudget() { if (++checks === 8) throw reason; }
    });
    await writeFuseFile(context.fs, "/out-01", original);
    await assert.rejects(async () => createQrencodeCommand().execute(context), error => error === reason);
    assert.equal(checks, 8);
    assert.deepEqual(await readFuseFile(context.fs, "/out-01"), original);
    assert.deepEqual(stdout, []);
    assert.deepEqual(stderr, []);
  });
}
