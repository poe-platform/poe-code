import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, type CommandContext, type CommandDefinition, type ShellValue } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import * as inspection from "./stream-inspection/shared.js";
import * as format from "./stream-format/shared.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function context(name: string, values: readonly ShellValue[]) {
  const argumentValues = createCommandArguments(values);
  const chunks: Uint8Array[] = [];
  let stderr = "";
  let stdinReads = 0;
  let fsReads = 0;
  const controller = new AbortController();
  const commandContext: CommandContext = {
    command: name, args: argumentValues.args, argumentValues,
    cwd: "/", env: {}, signal: controller.signal,
    fs: new Proxy(createMemoryFuseFileSystem(), {
      get() { fsReads++; throw new Error("unexpected filesystem access"); },
    }),
    stdin: { [Symbol.asyncIterator]() { stdinReads++; throw new Error("unexpected stdin read"); } },
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += decoder.decode(bytes); } },
  };
  return {
    commandContext, chunks, controller,
    get stdout() { return chunks.map(bytes => decoder.decode(bytes)).join(""); },
    get stderr() { return stderr; },
    assertNoReads() { assert.equal(stdinReads, 0); assert.equal(fsReads, 0); },
  };
}

function testInformationBudgets<Limits extends inspection.StreamInspectionLimits>(family: string, name: string, shared: {
  settings(options: inspection.StreamInspectionCommandsOptions): Limits;
  command(name: string, limits: Limits, run: (session: Pick<inspection.Session, "output">) => Promise<void>): CommandDefinition;
}) {
  for (const option of ["--help", "--version"]) {
    const expected = gnuInformationSync(name, [option])!;
    assert.ok(expected.startsWith(option === "--help" ? `Usage: ${name} ` : `${name} (`));
    for (const carrier of ["text", "bytes"]) {
      const values = carrier === "text" ? [option] : [shellValueFromBytes(encoder.encode(option)), shellValueFromBytes(Uint8Array.of(0xff))];
      const argumentBytes = encoder.encode(option).length + (carrier === "bytes" ? 1 : 0);
      for (const [budget, limits, rejection] of [
        ["defaults", {}, undefined],
        ["argument below", { maxArgumentBytes: argumentBytes - 1 }, "argument"],
        ["argument exact", { maxArgumentBytes: argumentBytes }, undefined],
        ["output below", { maxOutputBytes: encoder.encode(expected).length - 1 }, "output"],
        ["output exact", { maxOutputBytes: encoder.encode(expected).length }, undefined],
      ] as const) {
        test(`${family} ${option} ${carrier} ${budget}`, async () => {
          const invocation = context(name, values);
          let ran = false;
          const result = await shared.command(name, shared.settings({ limits }), async () => { ran = true; }).execute(invocation.commandContext);
          assert.equal(result.exitCode, rejection ? 1 : 0);
          assert.equal(ran, false);
          assert.equal(invocation.stdout, rejection ? "" : expected);
          if (rejection) assert.equal(invocation.chunks.length, 0);
          assert.equal(invocation.stderr, rejection ? `${name}: EFBIG: ${family} ${rejection} limit exceeded\n` : "");
          invocation.assertNoReads();
        });
      }
    }

    test(`${family} ${option} stages output within the chunk limit`, async () => {
      const invocation = context(name, [option]);
      const result = await shared.command(name, shared.settings({ limits: { maxChunkBytes: 7 } }), async () => { assert.fail("information must skip the handler"); }).execute(invocation.commandContext);
      assert.equal(result.exitCode, 0);
      assert.equal(invocation.stdout, expected);
      assert.ok(invocation.chunks.every(bytes => bytes.length <= 7));
      invocation.assertNoReads();
    });

    test(`${family} ${option} preserves broken-pipe status`, async () => {
      const invocation = context(name, [option]);
      invocation.commandContext.stdout.write = async () => { throw new FsError("EPIPE"); };
      const result = await shared.command(name, shared.settings({}), async () => { assert.fail("information must skip the handler"); }).execute(invocation.commandContext);
      assert.equal(result.exitCode, 141);
      assert.equal(invocation.stderr, "");
      invocation.assertNoReads();
    });

    for (const timing of ["before", "during"] as const) {
      test(`${family} ${option} preserves cancellation ${timing} publication`, async () => {
        const invocation = context(name, [option]);
        const reason = new Error("cancel information");
        if (timing === "before") invocation.controller.abort(reason);
        else invocation.commandContext.stdout.write = async () => {
          invocation.controller.abort(reason);
          await new Promise(() => {});
        };
        await assert.rejects(async () => shared.command(name, shared.settings({}), async () => { assert.fail("information must skip the handler"); }).execute(invocation.commandContext), error => error === reason);
        assert.equal(invocation.stderr, "");
        invocation.assertNoReads();
      });
    }
  }

  for (const [budget, limits, rejection] of [
    ["defaults", {}, undefined],
    ["argument below", { maxArgumentBytes: 2 }, "argument"],
    ["argument exact", { maxArgumentBytes: 3 }, undefined],
    ["output below", { maxOutputBytes: 1 }, "output"],
    ["output exact", { maxOutputBytes: 2 }, undefined],
  ] as const) {
    test(`${family} normal command ${budget}`, async () => {
      const invocation = context(name, ["-w8"]);
      let ran = false;
      const result = await shared.command(name, shared.settings({ limits }), async session => {
        ran = true;
        await session.output(encoder.encode("ab"));
      }).execute(invocation.commandContext);
      assert.equal(result.exitCode, rejection ? 1 : 0);
      assert.equal(ran, rejection !== "argument");
      assert.equal(invocation.stdout, rejection ? "" : "ab");
      if (rejection) assert.equal(invocation.chunks.length, 0);
      assert.equal(invocation.stderr, rejection ? `${name}: EFBIG: ${family} ${rejection} limit exceeded\n` : "");
    });
  }

  for (const args of [["--", "--help"], ["--invalid", "--help"], ["-w", "--help"]]) {
    test(`${family} preserves information recognition for ${args.join(" ")}`, async () => {
      const invocation = context(name, args);
      let ran = false;
      const result = await shared.command(name, shared.settings({}), async () => { ran = true; }).execute(invocation.commandContext);
      assert.equal(result.exitCode, 0);
      assert.equal(ran, true);
      assert.equal(invocation.chunks.length, 0);
      invocation.assertNoReads();
    });
  }
}

testInformationBudgets("stream-inspection", "od", inspection);
testInformationBudgets("stream-format", "nl", format);

for (const option of ["--help", "--version"]) {
  test(`unexpand validates its own options before ${option}`, async () => {
    const invocation = context("unexpand", ["-t", "bad", option]);
    let ran = false;
    const result = await format.command("unexpand", format.settings({}), async () => { ran = true; }).execute(invocation.commandContext);
    assert.equal(result.exitCode, 0);
    assert.equal(ran, true);
    assert.equal(invocation.stdout, "");
    invocation.assertNoReads();
  });
}
