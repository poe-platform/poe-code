import { writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-platform/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { memory as createMemory } from "./native-memory.mjs";
import { withSecretStoreFileLock as own } from "./lock-entry.mjs";
process.env.TSX_DISABLE_CACHE = "1";
const { tsImport } = await import("tsx/esm/api");
const { withSecretStoreFileLock: reference } = await tsImport("../../auth-store/src/transaction-lock.ts", import.meta.url);
const native = createRequire(import.meta.url)("../dist/auth-store-rust.node");

test("native lock lifecycle bounds waits without changing deadline edge behavior", () => {
  assert.equal(typeof native.NativeLockLifecycle, "function");
  for (const deadline of [0, 0.25, 10, Infinity, -Infinity, NaN]) {
    const lifecycle = new native.NativeLockLifecycle(deadline);
    for (const now of [0, 0.125, 1, 10, Infinity, -Infinity, NaN]) {
      const remaining = deadline - now;
      const expected = remaining <= 0
        ? { error: "Timed out waiting for secret-store transaction lock" }
        : { value: Math.min(10, remaining) };
      assert.deepEqual(lifecycle.waitDelay(now), expected);
    }
  }
});

test("public lock lifecycle preserves cleanup ownership, order and opaque failure identity", async () => {
  for (const scenario of ["success", "claim-collision", "claim-partial", "publication-collision", "publication-partial", "rename-failure", "rename-partial", "operation-failure", "cleanup-failure"]) {
    const outcomes = [];
    for (const lock of [reference, own]) {
      const memory = createMemory();
      const operationFailure = { reason: "original operation" };
      const ioFailure = Object.assign(new Error("original I/O"), { code: scenario.endsWith("collision") ? "EEXIST" : "EIO" });
      const cleanupFailure = new Error("original cleanup");
      const trace = [];
      const role = target => target.endsWith(".tmp") ? "temporary" : "claim";
      let operationCalls = 0;
      const handles = new Map();
      const fs = { ...memory,
        create: async (...args) => {
          const name = new TextDecoder().decode(args[1]), artifact = role(name);
          trace.push(`create:${artifact}`);
          if (scenario === "claim-collision" && artifact === "claim" || scenario === "publication-collision" && artifact === "temporary") {
            await writeFuseFile(memory, `/vault/lock/${name}`, new TextEncoder().encode("another owner's file"));
            throw ioFailure;
          }
          const file = await memory.create(...args);
          handles.set(file.fh, artifact);
          return file;
        },
        write: async (...args) => {
          const artifact = handles.get(args[1]); trace.push(`write:${artifact}`);
          const count = await memory.write(...args);
          if (scenario === "claim-partial" && artifact === "claim" || scenario === "publication-partial" && artifact === "temporary") throw ioFailure;
          return count;
        },
        rename: async (...args) => {
          trace.push("rename");
          if (scenario === "rename-failure") throw ioFailure;
          await memory.rename(...args);
          if (scenario === "rename-partial") throw ioFailure;
        },
        unlink: async (...args) => {
          trace.push(`unlink:${role(new TextDecoder().decode(args[1]))}`);
          if (scenario === "cleanup-failure") throw cleanupFailure;
          return memory.unlink(...args);
        }
      };
      const classify = error => error === operationFailure ? "operation" : error === ioFailure ? "io" : error === cleanupFailure ? "cleanup" : { name: error.name, message: error.message };
      let outcome;
      try {
        outcome = { result: await lock(fs, "/vault/lock", async () => {
          operationCalls++; trace.push("operation");
          if (scenario === "operation-failure" || scenario === "cleanup-failure") throw operationFailure;
          return 42;
        }) };
      } catch (error) {
        outcome = error instanceof AggregateError ? { name: error.name, message: error.message, errors: error.errors.map(classify) } : { error: classify(error) };
      }
      const remaining = await Promise.all((await readFuseDirectory(memory, "/vault/lock").then(entries => entries.map(entry => new TextDecoder().decode(entry.name)))).map(async name => [role(name), await readFuseFile(memory, `/vault/lock/${name}`).then(bytes => new TextDecoder().decode(bytes))]));
      outcomes.push({ outcome, trace, operationCalls, remaining });
    }
    assert.deepEqual(outcomes[1], outcomes[0], scenario);
  }
});
