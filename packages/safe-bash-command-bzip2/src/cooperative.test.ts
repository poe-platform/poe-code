import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBzip2Command } from "./index.js";

for (const failure of ["missing", "existing-output", "directory"] as const) {
  test(`bzip2 yields between ${failure} planning failures with frozen clocks`, async t => {
    const fs = createMemoryFuseFileSystem();
    const operands = Array.from({ length: 256 }, (_, index) => `/file${index}`);
    for (const operand of operands) {
      if (failure === "existing-output") {
        await writeFuseFile(fs, operand, new Uint8Array());
        await writeFuseFile(fs, operand + ".bz2", new Uint8Array());
      } else if (failure === "directory") {
        await mkdirFusePath(fs, operand);
      }
    }
    const lookup = t.mock.method(fs, "lookup");
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "setImmediate");
    Reflect.deleteProperty(globalThis, "setImmediate");
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, "setImmediate", descriptor); });
    t.mock.method(performance, "now", () => 0);
    const controller = new AbortController();
    const reason = new Error("planning cancellation");
    const timer = setTimeout(() => controller.abort(reason), 0);
    t.after(() => clearTimeout(timer));
    let diagnostics = 0;
    const result = createBzip2Command().execute({
      command: "bzip2", args: createCommandArguments(operands).args, cwd: "/", env: {},
      fs, signal: controller.signal, stdin: toByteSource(""),
      stdout: { write: async () => assert.fail("planning must not write output") },
      stderr: { write: async () => { diagnostics++; } },
    });
    await assert.rejects(async () => await result, error => error === reason);
    assert.ok(diagnostics > 0 && diagnostics < operands.length);
    const planned = new Set(lookup.mock.calls.map(call => new TextDecoder().decode(call.arguments[1])));
    assert.ok(planned.has("file0"));
    assert.ok(!planned.has("file255"), "planning must stop before the final operand");
  });
}

test("bzip2 reports both missing operands when not cancelled", async () => {
  let stderr = "";
  const result = await createBzip2Command().execute({
    command: "bzip2", args: createCommandArguments(["first", "second"]).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { write: async () => assert.fail("planning must not write output") },
    stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stderr, "bzip2: Can't open input file first: No such file or directory.\nbzip2: Can't open input file second: No such file or directory.\n");
});

test("bzip2 observes timer cancellation with frozen clocks and empty input chunks", async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "setImmediate");
  Reflect.deleteProperty(globalThis, "setImmediate");
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, "setImmediate", descriptor); });
  const now = Object.getOwnPropertyDescriptor(performance, "now");
  Object.defineProperty(performance, "now", { value: () => 0, configurable: true });
  t.after(() => { if (now) Object.defineProperty(performance, "now", now); else Reflect.deleteProperty(performance, "now"); });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timer cancellation")), 0);
  t.after(() => clearTimeout(timer));
  const result = createBzip2Command().execute({
    command: "bzip2", args: createCommandArguments([]).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: controller.signal,
    stdin: (async function* () { for (let i = 0; i < 10000; i++) yield new Uint8Array(); })(),
    stdout: { write: async () => {} }, stderr: { write: async () => {} },
  });
  await assert.rejects(async () => await result, /timer cancellation/);
});
