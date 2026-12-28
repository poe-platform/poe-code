import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { Reader } from "./awk-reader.js";
import { AwkRetention } from "./awk-retention.js";
import { createAwkCommand } from "./index.js";

for (const separator of ["::", "[|]+"] as const) {
  test(`awk ${separator} snapshots borrowed chunks without copying merged input`, async () => {
    const fs = createMemoryFuseFileSystem();
    const signal = new AbortController().signal;
    const budget = new Budget({
      command: "awk", args: [], cwd: "/", env: {}, fs, signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} },
    }, { maxBufferBytes: 1024 });
    const retention = new AwkRetention(1024, signal);
    const chunk = new Uint8Array(64);
    const terminator = separator === "::" ? "::" : "||";
    let closed = false;
    const reader = new Reader((async function* () {
      try {
        for (let index = 0; index < 6; index++) {
          chunk.fill(65 + index);
          yield chunk;
        }
        chunk.fill(terminator.charCodeAt(0));
        yield chunk.subarray(0, 2);
      } finally { chunk.fill(0); closed = true; }
    })(), budget, retention);
    const native = Uint8Array, copies: number[] = [];
    globalThis.Uint8Array = new Proxy(native, {
      construct(target, args, newTarget) {
        if (args[0] instanceof native && args[0].length > chunk.length) copies.push(args[0].length);
        return Reflect.construct(target, args, newTarget);
      },
    });
    try {
      assert.equal(await reader.read(separator), Array.from({ length: 6 }, (_, index) => String.fromCharCode(65 + index).repeat(64)).join(""));
      assert.equal(reader.terminator, terminator);
      assert.equal(await reader.read(separator), undefined);
      assert.deepEqual(copies, [], "merged input is already owned and must not be cloned before a read");
    } finally {
      globalThis.Uint8Array = native;
      await reader.close();
      fs.destroy();
    }
    assert.equal(closed, true);
    assert.equal(retention.retainedBytes, 0);
  });
}

test("awk snapshots a borrowed tail once when synchronous input falls back", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const budget = new Budget({
    command: "awk", args: [], cwd: "/", env: {}, fs, signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  }, {});
  const retention = new AwkRetention(32, signal), chunk = Uint8Array.of(97, 98, 99);
  const events: string[] = [];
  let phase = 0;
  const source = {
    [Symbol.asyncIterator]() { return this; },
    tryNextSync() {
      events.push("sync");
      if (phase++ === 0) return { done: false as const, value: chunk };
      return undefined;
    },
    async next() {
      events.push("async");
      chunk.fill(10);
      return { done: false as const, value: chunk.subarray(0, 1) };
    },
  };
  const reader = new Reader(source, budget, retention, () => { events.push("flush"); });
  const native = Uint8Array;
  let copies = 0;
  globalThis.Uint8Array = new Proxy(native, {
    construct(target, args, newTarget) {
      if (args[0] instanceof native && args[0].length === 3) copies++;
      return Reflect.construct(target, args, newTarget);
    },
  });
  try {
    assert.equal(reader.readSliceSync("\n", { source: "", start: 0, end: 0 }), false);
    assert.equal(await reader.read("\n"), "abc");
    assert.equal(reader.terminator, "\n");
    assert.deepEqual(events, ["sync", "sync", "flush", "async"]);
    assert.equal(copies, 1);
  } finally {
    globalThis.Uint8Array = native;
    await reader.close();
    fs.destroy();
  }
  assert.equal(retention.retainedBytes, 0);
});

for (const failure of ["read", "abort"] as const) {
  test(`awk releases merged input after ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new Error("stop record input");
    const budget = new Budget({
      command: "awk", args: [], cwd: "/", env: {}, fs, signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} },
    }, {});
    const retention = new AwkRetention(1024, controller.signal);
    const chunk = new Uint8Array(64).fill(120);
    let closed = false;
    const reader = new Reader((async function* () {
      try {
        yield chunk; yield chunk; yield chunk;
        if (failure === "abort") controller.abort(reason);
        throw reason;
      } finally { closed = true; }
    })(), budget, retention);
    try {
      await assert.rejects(reader.read("::"), error => error === reason);
    } finally { await reader.close(); fs.destroy(); }
    assert.equal(closed, true);
    assert.equal(retention.retainedBytes, 0);
  });
}

for (const separator of ["::", "END[0-9]+"] as const) {
  test(`awk enforces the input limit for ignored records with RS=${separator}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "", closed = false, pulls = 0;
    try {
      const result = await createAwkCommand({ maxBufferBytes: 4096 }).execute({
        command: "awk", args: [`BEGIN { RS="${separator}" } { next } END { print NR }`], cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {
          try {
            const chunk = new Uint8Array(2048).fill(120);
            for (let index = 0; index < 3; index++) { pulls++; yield chunk; }
          } finally { closed = true; }
        })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 2);
      assert.equal(stdout, "");
      assert.match(stderr, /text buffer limit exceeded/);
      assert.equal(pulls, 3);
      assert.equal(closed, true);
    } finally { fs.destroy(); }
  });
}
