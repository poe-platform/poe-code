import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

async function fixture(count = 9, repeats = 1) {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/files");
  for (let i = 0; i < count; i++) await writeFuseFile(memory, `/files/${i}`, new TextEncoder().encode(`hit${i}\n`.repeat(repeats)));
  const reads: { finish(): void; fail(error: Error): void; signal: AbortSignal | undefined }[] = [];
  let opened = 0, released = 0, active = 0, peak = 0;
  const fs = {
    ...memory,
    async open(...args: Parameters<typeof memory.open>) { const handle = await memory.open(...args); opened++; return handle; },
    async release(...args: Parameters<typeof memory.release>) { await setImmediate(); await memory.release(...args); released++; },
    async read(...args: Parameters<typeof memory.read>) {
      if (args[2] === 0n) {
        active++;
        peak = Math.max(peak, active);
        const signal = args[4]?.signal;
        try {
          await new Promise<void>((resolve, reject) => {
            const abort = () => reject(signal!.reason);
            const finish = () => { signal?.removeEventListener("abort", abort); resolve(); };
            reads.push({ finish, fail(error) { signal?.removeEventListener("abort", abort); reject(error); }, signal });
            if (signal?.aborted) abort();
            else signal?.addEventListener("abort", abort, { once: true });
          });
        } finally { active--; }
      }
      return memory.read(...args);
    },
  };
  delete fs.openReadRange;
  delete fs.openSnapshot;
  const controller = new AbortController();
  let stdout = "", stderr = "", output = "";
  function run(flags: string[] = [], maxOutputBytes?: number, sinkFailure?: Error) {
    const values = createCommandArguments(["--no-ignore", ...flags, "hit", "/files"]);
    return Promise.resolve(createRgCommand(maxOutputBytes === undefined ? {} : { maxOutputBytes }).execute({
      command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: controller.signal,
      stdout: { async write(bytes) { if (sinkFailure) throw sinkFailure; const text = new TextDecoder().decode(bytes); stdout += text; output += text; } },
      stderr: { async write(bytes) { const text = new TextDecoder().decode(bytes); stderr += text; output += text; } },
    }));
  }
  return { reads, controller, run, state: () => ({ opened, released, active, peak, stdout, stderr, output }) };
}

test("recursive reads overlap within a bounded window and preserve output order when reads finish backwards", async () => {
  const f = await fixture();
  const pending = f.run();
  await setImmediate();
  const width = f.reads.length;
  assert.equal(width, 4);
  assert.equal(f.state().peak, width);
  for (let start = 0; start < 9; start += width) {
    for (let turn = 0; f.reads.length < Math.min(start + width, 9) && turn < 100; turn++) await setImmediate();
    assert.equal(f.reads.length, Math.min(start + width, 9));
    const batch = f.reads.slice(start);
    for (const read of batch.toReversed()) read.finish();
    await setImmediate();
    assert.ok(f.state().peak <= width);
  }
  assert.equal((await pending).exitCode, 0);
  assert.equal(f.state().stdout, Array.from({ length: 9 }, (_, i) => `/files/${i}:hit${i}\n`).join(""));
  assert.equal(f.state().stderr, "");
  assert.equal(f.state().opened, f.state().released);
});

test("abort cancels all pending recursive reads and releases their handles", async () => {
  const f = await fixture();
  const pending = f.run();
  const reason = new Error("stop recursive reads");
  const rejected = assert.rejects(pending, error => error === reason);
  await setImmediate();
  assert.equal(f.reads.length, 4);
  f.controller.abort(reason);
  await rejected;
  assert.ok(f.reads.every(read => read.signal?.aborted));
  assert.equal(f.state().active, 0);
  assert.equal(f.state().opened, f.state().released);
});

test("output limit failure cancels pending reads before returning", async () => {
  const f = await fixture();
  const pending = f.run([], 1);
  await setImmediate();
  assert.equal(f.reads.length, 4);
  f.reads[0]!.finish();
  const result = await pending;
  assert.equal(result.exitCode, 2);
  assert.match(f.state().stderr, /output byte limit exceeded/);
  assert.ok(f.reads.slice(1).every(read => read.signal?.aborted));
  assert.equal(f.state().active, 0);
  assert.equal(f.state().opened, f.state().released);
});

test("quiet recursive search reads only the first matching file", async () => {
  const f = await fixture();
  const pending = f.run(["-q"]);
  await setImmediate();
  assert.equal(f.reads.length, 1);
  f.reads[0]!.finish();
  assert.equal((await pending).exitCode, 0);
  assert.equal(f.reads.length, 1);
  assert.equal(f.state().peak, 1);
  assert.equal(f.state().stdout, "");
  assert.equal(f.state().opened, f.state().released);
});

test("closed output cancels speculative reads and releases handles", async () => {
  const f = await fixture(9, 5000);
  const pending = f.run([], undefined, Object.assign(new Error("closed output"), { code: "EPIPE" }));
  await setImmediate();
  assert.equal(f.reads.length, 4);
  f.reads[0]!.finish();
  assert.equal((await pending).exitCode, 0);
  assert.ok(f.reads.slice(1).every(read => read.signal?.aborted));
  assert.equal(f.state().active, 0);
  assert.equal(f.state().opened, f.state().released);
});

test("a later file read failure is reported after the earlier match and before the next file", async () => {
  const f = await fixture(4);
  const pending = f.run();
  await setImmediate();
  assert.equal(f.reads.length, 4);
  f.reads[1]!.fail(new FsError("EIO", { message: "later read failed" }));
  f.reads[2]!.finish();
  f.reads[3]!.finish();
  await setImmediate();
  assert.equal(f.state().output, "");
  f.reads[0]!.finish();
  assert.equal((await pending).exitCode, 2);
  assert.match(f.state().stderr, /later read failed/);
  assert.equal(f.state().output, `/files/0:hit0\n${f.state().stderr}/files/2:hit2\n/files/3:hit3\n`);
  assert.equal(f.state().active, 0);
  assert.equal(f.state().opened, f.state().released);
});
