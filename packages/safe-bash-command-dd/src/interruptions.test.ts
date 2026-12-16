import assert from "node:assert/strict";
import test from "node:test";
import { FsError, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createProcessSignalChannel } from "safe-bash-contracts/process";
import { bytes, run } from "./helpers.js";
import { openDdFile } from "./io.js";

for (const name of ["SIGINFO", "SIGUSR1", "SIGINT"]) {
  for (const status of ["noxfer", "none"]) {
    test(`${name} reports with status=${status} and preserves copied bytes`, async () => {
      const signals = createProcessSignalChannel();
      let reads = 0, closed = 0;
      const result = await run(["bs=2", `status=${status}`], undefined, { processSignals: signals }, {
        async openFile(context, request) {
          if (request.direction === "output") return openDdFile(context, request);
          return {
            async read() {
              if (++reads === 1) return bytes("ab");
              if (reads === 2) {
                await signals.send({ name, number: name === "SIGINT" ? 2 : 10, target: "process-group" });
                context.signal.throwIfAborted();
                return bytes("cd");
              }
              return bytes("");
            },
            async close() { closed++; },
          };
        },
      });
      assert.equal(result.exitCode, name === "SIGINT" ? 130 : 0, result.stderr);
      assert.deepEqual(result.stdout, bytes(name === "SIGINT" ? "ab" : "abcd"));
      assert.equal(result.stderr, status === "none" ? "" : "1+0 records in\n1+0 records out\n" + (name === "SIGINT" ? "" : "2+0 records in\n2+0 records out\n"));
      assert.equal(closed, 1);
      await assert.rejects(signals.send({ name, number: 2, target: "process-group" }), /No process signal subscriber/);
    });
  }
}

for (const noerror of [false, true]) {
  test(`EINTR retries the same input block without noerror recovery (${noerror})`, async () => {
    let reads = 0;
    const seeks: bigint[] = [];
    const result = await run(["bs=2", "count=1", "status=noxfer", ...(noerror ? ["conv=noerror,sync"] : [])], undefined, {}, {
      async openFile(context, request) {
        if (request.direction === "output") return openDdFile(context, request);
        return {
          async read() { if (++reads === 1) throw new FsError("EINTR"); return bytes("ab"); },
          async seek(offset) { seeks.push(offset); },
          async close() {},
        };
      },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, bytes("ab"));
    assert.equal(result.stderr, "1+0 records in\n1+0 records out\n");
    assert.equal(reads, 2);
    assert.deepEqual(seeks, []);
  });
}

test("interrupted writes retry only the remaining bytes", async () => {
  let writes = 0;
  const accepted: number[] = [];
  const result = await run(["bs=2", "status=noxfer"], bytes("ab"), {}, {
    async openFile(context, request) {
      if (request.direction === "input") return openDdFile(context, request);
      return {
        async write(chunk) {
          if (++writes === 2) throw new FsError("EINTR");
          accepted.push(chunk[0]!);
          return 1;
        },
        async close() {},
      };
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(accepted, [...bytes("ab")]);
  assert.equal(writes, 3);
  assert.equal(result.stderr, "1+0 records in\n1+0 records out\n");
});

test("interrupted reads still exhaust the read budget", async () => {
  let reads = 0;
  const result = await run(["status=none"], undefined, {}, {
    maxReadOperations: 2,
    async openFile(context, request) {
      if (request.direction === "output") return openDdFile(context, request);
      return { async read() { reads++; throw new FsError("EINTR"); }, async close() {} };
    },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "dd: input operation limit exceeded\n");
  assert.equal(reads, 2);
});

for (const direction of ["input", "output"] as const) {
  test(`cancellation wins over ${direction} EINTR without retry`, async () => {
    const controller = new AbortController();
    let calls = 0, closed = 0;
    const interrupt = async (): Promise<never> => { calls++; controller.abort(false); throw new FsError("EINTR"); };
    await assert.rejects(run(["status=none"], bytes("ab"), { signal: controller.signal }, {
      async openFile(context, request) {
        if (request.direction !== direction) return openDdFile(context, request);
        return { read: interrupt, write: interrupt, async close() { closed++; } };
      },
    }), reason => reason === false);
    assert.equal(calls, 1);
    assert.equal(closed, 1);
  });
}

test("INFO reports while a read is pending, then SIGINT cancels that read", async () => {
  const signals = createProcessSignalChannel();
  let ready!: () => void;
  const pending = new Promise<void>(resolve => { ready = resolve; });
  const stderr: Uint8Array[] = [];
  let closed = 0;
  const execution = run(["status=noxfer"], undefined, {
    processSignals: signals,
    stderr: { async write(chunk) { stderr.push(chunk.slice()); } },
  }, {
    async openFile(context, request) {
      if (request.direction === "output") return openDdFile(context, request);
      return {
        async read() {
          ready();
          return new Promise<Uint8Array>((_resolve, reject) => {
            context.signal.addEventListener("abort", () => reject(context.signal.reason), { once: true });
          });
        },
        async close() { closed++; },
      };
    },
  });
  await pending;
  await assert.rejects(signals.send({ name: "SIGTERM", number: 15, target: "process-group" }), /signal not supported/);
  await signals.send({ name: "SIGUSR1", number: 10, target: "process-group" });
  assert.equal(Buffer.concat(stderr).toString(), "0+0 records in\n0+0 records out\n");
  await signals.send({ name: "SIGINT", number: 2, target: "process-group" });
  assert.equal((await execution).exitCode, 130);
  assert.equal(Buffer.concat(stderr).toString(), "0+0 records in\n0+0 records out\n".repeat(2));
  assert.equal(closed, 1);
});

test("an interrupted opaque generator cannot silently become EOF", async () => {
  const stdin = (async function* () { yield bytes("ab"); throw new FsError("EINTR"); })();
  const result = await run(["bs=2", "status=none", "conv=noerror"], undefined, { stdin });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "dd: interrupted input stream cannot resume\n");
  assert.deepEqual(result.stdout, bytes("ab"));
});

for (const direction of ["input", "output"] as const) {
  test(`persistent ${direction} interruptions yield to the execution budget`, async () => {
    let attempts = 0;
    const reason = new Error("execution budget exhausted");
    await assert.rejects(run(["status=none"], bytes("ab"), {
      checkBudget() { if (attempts === 3) throw reason; },
    }, {
      async openFile(context, request) {
        if (request.direction !== direction) return openDdFile(context, request);
        const interrupt = async (): Promise<never> => { attempts++; throw new FsError("EINTR"); };
        return { read: interrupt, write: interrupt, async close() {} };
      },
    }), error => error === reason);
    assert.equal(attempts, 3);
  });
}

for (const flag of ["conv=fsync", "oflag=dsync"]) {
  test(`retained descriptors retry interrupted reads, writes and ${flag} without duplicating data`, async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/input", bytes("abcd"));
    let reads = 0, writes = 0, syncs = 0;
    const fs = { ...backing,
      async read(...args: Parameters<typeof backing.read>) {
        if (++reads === 1) throw new FsError("EINTR");
        return backing.read(...args);
      },
      async write(...args: Parameters<NonNullable<typeof backing.write>>) {
        if (++writes === 2) throw new FsError("EINTR");
        return backing.write!(...args);
      },
      async fsync() { if (++syncs === 1) throw new FsError("EINTR"); },
    };
    const result = await run(["if=/input", "of=/output", "bs=2", "status=noxfer", flag], undefined, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "2+0 records in\n2+0 records out\n");
    assert.deepEqual(await readFuseFile(backing, "/output"), bytes("abcd"));
    assert.equal(reads, 4);
    assert.equal(writes, 3);
    assert.equal(syncs, flag === "conv=fsync" ? 2 : 3);
    await backing.destroy();
  });
}

test("SIGINT during final synchronization reports once and returns 130", async () => {
  const signals = createProcessSignalChannel();
  let closed = 0;
  const result = await run(["conv=fsync", "status=noxfer"], bytes("ab"), { processSignals: signals }, {
    async openFile(context, request) {
      if (request.direction === "input") return openDdFile(context, request);
      return {
        async write(chunk) { return chunk.length; },
        async sync() {
          await signals.send({ name: "SIGINT", number: 2, target: "process-group" });
          context.signal.throwIfAborted();
        },
        async close() { closed++; },
      };
    },
  });
  assert.equal(result.exitCode, 130);
  assert.equal(result.stderr, "0+1 records in\n0+1 records out\n");
  assert.equal(closed, 1);
});

test("an opaque retained stdin cursor cannot turn EINTR into successful EOF", async () => {
  let reads = 0;
  const result = await run(["bs=2", "status=none", "conv=noerror"], undefined, {
    stdinInput: {
      position: 0,
      async read() {
        if (++reads === 1) return { done: false, value: bytes("ab") };
        if (reads === 2) throw new FsError("EINTR");
        return { done: true, value: undefined };
      },
    },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "dd: interrupted input stream cannot resume\n");
  assert.deepEqual(result.stdout, bytes("ab"));
  assert.equal(reads, 2);
});
