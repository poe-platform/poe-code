import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { BridgeClient } from "../bridge/client.mjs";
import { readFrames, writeFrame } from "../bridge/transport.mjs";

function connection(t) {
  const input = new PassThrough(), output = new PassThrough();
  const client = new BridgeClient(input, output);
  const frames = readFrames(output);
  t.after(async () => { await client.close(); output.destroy(); });
  return { input, output, client, frames };
}

test("multiplexes overlapping FUSE calls and preserves errno", async t => {
  const { input, client, frames } = connection(t);
  await writeFrame(input, 0, 0, Buffer.from('{"cwd":"/"}'));
  assert.deepEqual(await client.initial, { cwd: "/" });
  const a = client.request(Uint8Array.of(1)), b = client.request(Uint8Array.of(2));
  const first = (await frames.next()).value, second = (await frames.next()).value;
  await writeFrame(input, 2, second.id, Buffer.from("second"));
  assert.equal(Buffer.from(await b).toString(), "second");
  const rejected = assert.rejects(a, { code: "ENOENT" });
  await writeFrame(input, 3, first.id, Buffer.from("ENOENT: missing"));
  await rejected;
});

test("cancellation rejects with the original reason and tolerates a late reply", async t => {
  const { input, client, frames } = connection(t);
  const controller = new AbortController();
  const pending = client.request(Uint8Array.of(1), { signal: controller.signal });
  const request = (await frames.next()).value;
  const rejected = assert.rejects(pending, error => error === false);
  controller.abort(false);
  await rejected;
  const cancelled = (await frames.next()).value;
  assert.equal(cancelled.type, 4);
  assert.equal(cancelled.id, request.id);
  await writeFrame(input, 2, request.id, Buffer.alloc(0));
  const next = client.request(Uint8Array.of(2));
  const subsequent = (await frames.next()).value;
  await writeFrame(input, 2, subsequent.id, Buffer.from("alive"));
  assert.equal(Buffer.from(await next).toString(), "alive");
});

test("source registration stays lazy and each parent pull requests one chunk", async t => {
  const { input, client, frames } = connection(t);
  let opened = 0, pulls = 0, returned = 0;
  const source = { [Symbol.asyncIterator]() { opened++; return {
    async next() { pulls++; return { done: false, value: Uint8Array.of(pulls) }; },
    async return() { returned++; return { done: true }; }
  }; } };
  const untouched = client.registerSource(source);
  await untouched.retire();
  assert.equal(opened, 0);
  const registered = client.registerSource(source);
  const id = Buffer.alloc(4); id.writeUInt32LE(registered.id);
  await writeFrame(input, 5, 101, id);
  const chunk = (await frames.next()).value;
  assert.equal(chunk.type, 6);
  assert.equal(chunk.id, 101);
  assert.deepEqual([...chunk.payload], [1, 1]);
  assert.equal(pulls, 1);
  await writeFrame(input, 8, 102, id);
  assert.equal((await frames.next()).value.type, 6);
  await registered.retire();
  assert.equal(returned, 1);
});

test("source failures return to the requesting JS caller with their identity", async t => {
  const { input, client, frames } = connection(t);
  const reason = new Error("producer refused");
  const source = client.registerSource({ [Symbol.asyncIterator]() { return { async next() { throw reason; } }; } });
  const request = client.request(Uint8Array.of(1));
  const operation = (await frames.next()).value;
  const id = Buffer.alloc(4); id.writeUInt32LE(source.id);
  await writeFrame(input, 5, 99, id);
  const failed = (await frames.next()).value;
  assert.equal(failed.type, 7);
  const rejected = assert.rejects(request, error => error === reason);
  await writeFrame(input, 3, operation.id, failed.payload);
  await rejected;
  await source.retire();
});

test("parent EOF rejects pending calls and closes started producers", async t => {
  const { input, client, frames } = connection(t);
  let closed = false;
  const source = client.registerSource({ async *[Symbol.asyncIterator]() {
    try { yield Uint8Array.of(1); } finally { closed = true; }
  } });
  const id = Buffer.alloc(4); id.writeUInt32LE(source.id);
  await writeFrame(input, 5, 1, id);
  await frames.next();
  const pending = client.request(Uint8Array.of(1));
  await frames.next();
  const rejected = assert.rejects(pending, /closed/i);
  input.end();
  await rejected;
  await client.closed;
  assert.equal(closed, true);
});

import { createFuseFileSystem } from "../src/fuse-bridge.js";
import { decodeRequest, encodeResult } from "../src/fuse-wire.js";
import { fuseReferences } from "../src/fuse-refs.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile, readFuseFile, renameFusePath } from "@poe-code/safe-fs/runtime-core";

test("borrowed wire views retain live inode identity without replacing concurrent host changes", async t => {
  const { input, output, client, frames } = connection(t);
  const backing = createMemoryFuseFileSystem();
  t.after(() => backing.destroy());
  await writeFuseFile(backing, "/file", Buffer.from("old"));
  const callerEntry = await backing.lookup(backing.root, Buffer.from("file"));
  const callerHandle = await backing.open(callerEntry.ino, { access: "read" });
  const refs = fuseReferences(true);
  refs.root(backing.root);
  const calls = [];
  const server = (async () => {
    for await (const { type, id, payload } of frames) {
      assert.equal(type, 1);
      const { operation, args } = decodeRequest(payload, refs);
      calls.push(operation);
      try {
        const value = operation === "root" ? backing.root : operation === "pathLimits" ?
          { maxPathBytes: 0xffffffff, maxPathComponents: 0xffffffff } : await backing[operation](...args);
        const answer = encodeResult(operation, value, refs);
        refs.acquire(operation, args, value);
        refs.retire(operation, args);
        await writeFrame(input, 2, id, answer);
      } catch (error) {
        await writeFrame(input, 3, id, Buffer.from(error.message));
      }
    }
  })().catch(error => { if (!output.destroyed) throw error; });
  t.after(() => server);
  const remote = await createFuseFileSystem(client.request, client.registerSource);
  const entry = await remote.lookup(remote.root, Buffer.from("file"));
  const handle = await remote.open(entry.ino, { access: "readwrite" });
  await renameFusePath(backing, "/file", "/retained");
  await writeFuseFile(backing, "/file", Buffer.from("new"));
  await writeFuseFile(backing, "/concurrent", Buffer.from("keep"));
  assert.equal(Buffer.from(await remote.read(entry.ino, handle, 0n, 3)).toString(), "old");
  assert.equal(await remote.write(entry.ino, handle, 0n, Buffer.from("OLD")), 3);
  await remote.destroy();
  assert.equal(calls.includes("destroy"), false);
  assert.equal(Buffer.from(await backing.read(callerEntry.ino, callerHandle, 0n, 3)).toString(), "OLD");
  assert.equal(Buffer.from(await readFuseFile(backing, "/file")).toString(), "new");
  assert.equal(Buffer.from(await readFuseFile(backing, "/concurrent")).toString(), "keep");
  await backing.release(callerEntry.ino, callerHandle);
  await backing.forget(callerEntry.ino, 1);
});
