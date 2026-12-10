import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, createDeviceFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createLlmCommand } from "./command.js";

test("explicit nonstream output withholds partial provider text on failure", async () => {
  const command = createLlmCommand({ defaultModel: "model", providers: [{ name: "fixture", models: [{ id: "model" }], async *complete() { yield "partial"; throw new Error("provider failed"); } }] });
  for (const noStream of [false, true]) {
    const chunks: Uint8Array[] = [];
    const fs = createMemoryFuseFileSystem();
    const result = await command.execute({ command: "llm", args: ["test", ...(noStream ? ["--no-stream"] : [])], fs: fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write(chunk) { chunks.push(chunk.slice()); } }, stderr: { async write() {} } });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.concat(chunks).toString(), noStream ? "" : "partial");
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
});


test("nonstream output uses caller retained storage with bounded writes and reads", async () => {
  const backing = createMemoryFuseFileSystem();
  let stages = 0, largestWrite = 0, largestRead = 0, output = 0;
  const core=backing;
  const fs={...core,
    async createAnonymous(...args:Parameters<NonNullable<typeof core.createAnonymous>>){stages++;return core.createAnonymous!(...args);},
    async write(...args:Parameters<NonNullable<typeof core.write>>){largestWrite=Math.max(largestWrite,args[3].length);return core.write!(...args);},
    async read(...args:Parameters<typeof core.read>){largestRead=Math.max(largestRead,args[3]);return core.read(...args);},
  };
  const command = createLlmCommand({ defaultModel: "model", providers: [{
    name: "fixture", models: [{ id: "model" }], async *complete() {
      for (let i = 0; i < 16; i++) yield "x".repeat(65536);
    },
  }] });
  const result = await command.execute({ command: "llm", args: ["test", "--no-stream"], fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { assert.ok(bytes.byteLength <= 16384); output += bytes.byteLength; } },
    stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(output, 16 * 65536 + 1);
  assert.equal(stages, 1);
  assert.ok(largestWrite > 0 && largestWrite <= 16384);
  assert.ok(largestRead > 0 && largestRead <= 16384);
  assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});


test("spool cancellation retires a retained reader acquired after cleanup", async () => {
  const { createLlmSpool } = await import("./retained-spool.js");
  const backing = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let entered!: () => void, release!: () => void, closes = 0;
  const opening = new Promise<void>(resolve => { entered = resolve; });
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const core=backing;
  const fs={...core,
    async open(...args:Parameters<typeof core.open>){const fh=await core.open(...args);entered();await barrier;return fh;},
    async release(...args:Parameters<typeof core.release>){closes++;await core.release(...args);},
  };
  const spool = await createLlmSpool(fs, "/", controller.signal);
  await spool.write(Uint8Array.of(1, 2));
  const pending = spool.lease();
  await opening;
  controller.abort(new Error("cancelled"));
  await spool.close(); release();
  await assert.rejects(pending, /cancelled|closed/);
  assert.equal(closes, 2);
  assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});


test("nonstream output stages beneath a device-aware root directory", async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem());
  const initialEntries = await readFuseDirectory(fs, "/");
  const output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const command = createLlmCommand({ defaultModel: "model", providers: [{
    name: "fixture", models: [{ id: "model" }], async *complete() { yield "answer"; },
  }] });
  const result = await command.execute({ command: "llm", args: ["test", "--no-stream"], fs: fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { output.push(bytes.slice()); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } },
  });
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  assert.equal(Buffer.concat(output).toString(), "answer\n");
  assert.deepEqual(await readFuseDirectory(fs, "/"), initialEntries);
});
