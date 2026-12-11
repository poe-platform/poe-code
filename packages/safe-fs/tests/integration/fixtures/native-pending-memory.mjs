import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { open, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Worker } from "node:worker_threads";

const { allocated } = createRequire(import.meta.url)(process.argv[2]);
const loader = new URL("../../../dist/native/fs-seek/loader.mjs", import.meta.url).href;
const root = fileURLToPath(new URL("./", import.meta.url));
const operation = process.argv[3];
// The parent keeps this borrowed descriptor alive across every Worker exit.
const file = await open(new URL("allocator-stats.c", import.meta.url));
const size = (await file.stat({ bigint: true })).size;
// The file operations have initialized libuv; no Worker threads exist yet.
const threads = new Set(await readdir("/proc/self/task"));

async function run(mode) {
  const worker = new Worker(`
    const assert = require("node:assert/strict");
    const { parentPort, workerData } = require("node:worker_threads");
    (async () => {
      const binding = await (await import(workerData.loader)).loadBinding();
      const seek = workerData.operation === "seek";
      const root = seek ? undefined : await binding.realRoot(Buffer.from(workerData.root));
      if (root) assert.equal(root.errno, 0);
      if (workerData.mode === "settled" && !seek) {
        const { readdirSync } = require("node:fs");
        const descriptors = readdirSync("/proc/self/fd").length;
        const error = new Error("metadata construction failed");
        Object.defineProperty(Object.prototype, "stat", {
          configurable: true, set() { throw error; }
        });
        try { await assert.rejects(binding.realRoot(Buffer.from(workerData.root)), reason => reason === error); }
        finally { delete Object.prototype.stat; }
        assert.equal(readdirSync("/proc/self/fd").length, descriptors, "Rejected root leaked a descriptor");
      }
      if (workerData.mode === "settled" && seek) {
        for (const args of [[], [0, 1], ["0"], [0n], [NaN], [Infinity], [1.5], [2147483648], [-2147483649]]) {
          assert.throws(() => binding.seekEnd(...args), TypeError);
        }
        assert.deepEqual(await binding.seekEnd(-1), { errno: 9, offset: -1n });
        const error = new Error("seek result construction failed");
        Object.defineProperty(Object.prototype, "offset", {
          configurable: true, set() { throw error; }
        });
        try { await assert.rejects(binding.seekEnd(workerData.fd), reason => reason === error); }
        finally { delete Object.prototype.offset; }
      }
      const pending = Array.from({ length: 8192 }, () => seek ? binding.seekEnd(workerData.fd) : binding.realGetattr(root.fd));
      if (workerData.mode === "pending") {
        parentPort.postMessage("queued");
        // Do not allow completion callbacks to settle before termination.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      } else {
        for (const result of await Promise.all(pending)) {
          assert.equal(result.errno, 0);
          if (seek) assert.equal(result.offset, workerData.size);
          else assert.equal(typeof result.stat.ino, "bigint");
        }
        if (root) assert.equal((await binding.realClose(root.fd)).errno, 0);
        parentPort.postMessage("settled");
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `, { eval: true, workerData: { loader, root, mode, operation, fd: file.fd, size } });
  try {
    await new Promise((resolve, reject) => {
      worker.once("error", reject);
      worker.once("exit", code => mode === "settled" && code === 0 ? resolve() : reject(new Error(`Worker exited ${code}`)));
      worker.once("message", message => {
        if (mode === "pending" && message === "queued") resolve();
      });
    });
  } finally {
    await worker.terminate();
    // Linux can still list a joined thread while it finishes kernel teardown.
    // Wait for identities to disappear so a retiring thread cannot mask a leak.
    const deadline = performance.now() + 5000;
    for (;;) {
      const remaining = (await readdir("/proc/self/task")).filter(thread => !threads.has(thread));
      if (remaining.length === 0) break;
      assert.ok(performance.now() < deadline, `Worker leaked threads: ${remaining.join(", ")}`);
      await nextTurn();
    }
  }
}

async function measure() {
  await nextTurn();
  global.gc();
  return allocated();
}

// Warm up Node's Worker infrastructure before checking descriptor counts.
await run("settled");
await run("pending");
const descriptors = (await readdir("/proc/self/fd")).length;
const growth = [];
for (const mode of ["settled", "pending", "settled", "pending"]) {
  const before = await measure();
  for (let round = 0; round < 16; round++) await run(mode);
  const bytes = await measure() - before;
  growth.push(bytes);
  console.log(JSON.stringify({ mode, allocatedGrowth: bytes }));
  assert.equal((await readdir("/proc/self/fd")).length, descriptors, "Worker leaked descriptors");
}
const limit = Math.max(growth[0], growth[2], 0) + 1024 * 1024;
for (const index of [1, 3]) {
  assert.ok(growth[index] <= limit,
    `pending teardown retained ${growth[index]} live native bytes; settled controls ${growth[0]}, ${growth[2]}`);
}
assert.equal((await file.stat({ bigint: true })).size, size, "Worker closed a borrowed descriptor");
await file.close();
