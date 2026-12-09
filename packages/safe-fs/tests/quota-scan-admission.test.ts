import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { FileSystemQuotaError, createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { FsError } from "../src/contracts/errors.js";
import type { FsOptions } from "../src/contracts/filesystem.js";
import type { FuseDirectoryEntry, FuseFileSystem } from "../src/contracts/fuse.js";
import { readFuseFile, readFuseDirectory, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { linkFusePath, mkdirFusePath, removeFusePath, setattrFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);

for (const name of ["maxBytes", "maxFileBytes", "maxOpenFiles", "maxScanEntries", "maxScanDepth"] as const) {
  for (const value of [-1, 0.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1, null, "1"]) {
    test(`quota rejects invalid ${name}: ${String(value)}`, () => {
      assert.throws(() => Reflect.apply(createQuotaFuseFileSystem, undefined, [createMemoryFuseFileSystem(), { maxBytes: 8, [name]: value }]),
        { name: "RangeError", message: `${name} must be a nonnegative safe integer or Infinity` });
    });
  }
}

test("quota bounds census pages without enabling a namespace cap when only bytes are configured", async () => {
  const raw = createMemoryFuseFileSystem(), readdir = raw.readdir;
  const signal = new AbortController().signal;
  const allowances: number[] = [];
  raw.readdir = async (ino, dh, offset, maximum, controls) => {
    assert.equal(controls?.signal?.aborted, false); allowances.push(maximum);
    return readdir(ino, dh, offset, maximum, controls);
  };
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 1 });
  try { await writeFuseFile(quota, "/a", bytes("a"), { signal }); assert.ok(allowances.length); assert.ok(allowances.every(value => value === 256)); }
  finally { await quota.destroy(); }
});

test("quota admits zero entry/depth limits for an empty census, not a namespace maximum", async () => {
  const raw = createMemoryFuseFileSystem(), quota = createQuotaFuseFileSystem(raw, { maxBytes: 8, maxScanEntries: 0, maxScanDepth: 0 });
  try {
    // A zero-byte creation can pass the empty census. Its later write must scan
    // the newly created entry and fail without acquiring more namespace budget.
    const file = await quota.create!(quota.root, bytes("a"), { flag: "wx" });
    await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("a")), { code: "EFBIG" });
    await quota.release(file.ino, file.fh); await quota.forget(file.ino, 1);
    assert.deepEqual(await readFuseFile(raw, "/a"), bytes(""));
    await removeFusePath(quota, "/a");
    const next = await quota.create!(quota.root, bytes("b"), { flag: "wx" });
    await quota.release(next.ino, next.fh); await quota.forget(next.ino, 1);
  } finally { await quota.destroy(); }
});

test("quota shares remaining entries across directories and resets per census", async () => {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/dir"); await writeFuseFile(raw, "/dir/a", bytes("a"));
  const dir = await resolveFusePath(raw, "/dir"), readdir = raw.readdir;
  const requests: [string, number][] = [];
  raw.readdir = async (ino, dh, offset, maximum, controls) => {
    requests.push([ino === dir.ino ? "/dir" : "/", maximum]);
    return readdir(ino, dh, offset, maximum, controls);
  };
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 8, maxScanEntries: 2, maxScanDepth: 1 });
  const file = await resolveFusePath(quota, "/dir/a"), fh = await quota.open(file.ino, { access: "write" });
  try {
    await quota.append!(file.ino, fh, bytes("b")); await quota.append!(file.ino, fh, bytes("c"));
    // One extra entry is requested to detect exhaustion rather than accept a
    // truncated page as the complete namespace.
    assert.deepEqual(requests, [["/", 3], ["/dir", 2], ["/", 3], ["/dir", 2]]);
    await writeFuseFile(raw, "/dir/b", bytes("x"));
    await assert.rejects(quota.append!(file.ino, fh, bytes("d")), { code: "EFBIG" });
    assert.deepEqual(await readFuseFile(raw, "/dir/a"), bytes("abc"));
    await removeFusePath(raw, "/dir/b"); await quota.append!(file.ino, fh, bytes("d"));
    assert.deepEqual(await readFuseFile(raw, "/dir/a"), bytes("abcd"));
  } finally { await quota.release(file.ino, fh); await file.forget(); await dir.forget(); await quota.destroy(); }
});

test("quota rejects an oversized provider page before entry access or lookup", async () => {
  const raw = createMemoryFuseFileSystem();
  let inspected = 0, lookups = 0;
  const lookup = raw.lookup;
  raw.lookup = async (...args) => { lookups++; return lookup(...args); };
  raw.readdir = async () => ({ entries: [1, 2, 3].map(next => ({
    get name() { inspected++; return bytes("a"); }, type: "file", nextOffset: BigInt(next),
  })), eof: true });
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 8, maxScanEntries: 1 });
  try {
    await assert.rejects(quota.create!(quota.root, bytes("new"), { flag: "wx" }), { code: "EIO" });
    assert.equal(inspected, 0); assert.equal(lookups, 0);
    await assert.rejects(statFusePath(raw, "/new"), { code: "ENOENT" });
  } finally { await quota.destroy(); }
});

for (const depth of [0, 2]) test(`quota admits depth ${depth} and refuses the next directory level`, async () => {
  const raw = createMemoryFuseFileSystem(), path = depth ? "/a/b" : "";
  if (path) await mkdirFusePath(raw, path, { recursive: true });
  await writeFuseFile(raw, path + "/file", bytes("a"));
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 8, maxScanDepth: depth, maxScanEntries: 8 });
  try {
    await writeFuseFile(quota, path + "/file", bytes("b"), { flag: "a" });
    await mkdirFusePath(raw, path + "/deeper");
    const deeper = await resolveFusePath(raw, path + "/deeper"), opendir = raw.opendir;
    let opened = false;
    raw.opendir = async (...args) => { if (args[0] === deeper.ino) opened = true; return opendir(...args); };
    try {
      await assert.rejects(writeFuseFile(quota, path + "/file", bytes("c"), { flag: "a" }), { code: "EFBIG" });
      assert.equal(opened, false); assert.deepEqual(await readFuseFile(raw, path + "/file"), bytes("ab"));
    } finally { await deeper.forget(); }
  } finally { await quota.destroy(); }
});

test("quota preserves backend refusal and falsey cancellation before inspecting replies", async () => {
  const raw = createMemoryFuseFileSystem(), failure = new FsError("EACCES");
  raw.readdir = async () => { throw failure; };
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 8, maxScanEntries: 0 });
  try {
    await assert.rejects(quota.create!(quota.root, bytes("new"), { flag: "wx" }), error => error === failure);
    for (const reason of [false, 0, "", null]) {
      const controller = new AbortController(); let inspected = 0;
      raw.readdir = async () => { controller.abort(reason); return { entries: [{ get name() { inspected++; return bytes("a"); }, type: "file", nextOffset: 1n }], eof: true }; };
      await assert.rejects(quota.create!(quota.root, bytes("new"), { flag: "wx", signal: controller.signal }), error => error === reason);
      assert.equal(inspected, 0);
    }
    await assert.rejects(statFusePath(raw, "/new"), { code: "ENOENT" });
  } finally { await quota.destroy(); }
});

for (const append of [false, true]) test(`quota scan refusal closes a ${append ? "append" : "truncate-first"} stream and preserves accepted prefix`, async () => {
  const raw = createMemoryFuseFileSystem(); await writeFuseFile(raw, "/file", bytes("old"));
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 16, maxScanEntries: 1 });
  let yielded = 0, closed = 0;
  const source = (async function* () { try {
    yielded++; yield bytes("a"); await writeFuseFile(raw, "/outside", bytes("x"));
    yielded++; yield bytes("b"); yielded++; yield bytes("c");
  } finally { closed++; } })();
  try {
    await assert.rejects(writeFuseFile(quota, "/file", source, { flag: append ? "a" : "w" }), { code: "EFBIG" });
    assert.equal(yielded, 2); assert.equal(closed, 1);
    assert.deepEqual(await readFuseFile(raw, "/file"), bytes(append ? "olda" : "a"));
    assert.deepEqual(await readFuseFile(raw, "/outside"), bytes("x"));
  } finally { await quota.destroy(); }
});

test("quota retains byte/alias admission independently of scan admission", async () => {
  const raw = createMemoryFuseFileSystem(); await writeFuseFile(raw, "/a", bytes("a")); await linkFusePath(raw, "/a", "/b");
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 4, maxScanEntries: 2, maxScanDepth: 0 });
  try {
    await writeFuseFile(quota, "/a", bytes("b"), { flag: "a" });
    await assert.rejects(writeFuseFile(quota, "/a", bytes("c"), { flag: "a" }), FileSystemQuotaError);
    assert.deepEqual(await readFuseFile(raw, "/b"), bytes("ab"));
  } finally { await quota.destroy(); }
});

test("quota keeps per-wrapper queue ownership and allows independent writers", async () => {
  const raw = createMemoryFuseFileSystem(); await writeFuseFile(raw, "/a", bytes("a"));
  const readdir = raw.readdir;
  let resume!: () => void, entered!: () => void, calls = 0;
  const held = new Promise<void>(resolve => { resume = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  raw.readdir = async (...args) => { if (++calls === 1) { entered(); await held; } return readdir(...args); };
  const first = createQuotaFuseFileSystem(raw, { maxBytes: 16, maxScanEntries: 1 });
  const independent = createQuotaFuseFileSystem(raw, { maxBytes: 16, maxScanEntries: 1 });
  const entry = await first.lookup(first.root, bytes("a")), fh = await first.open(entry.ino, { access: "write" });
  const other = await independent.lookup(independent.root, bytes("a")), oh = await independent.open(other.ino, { access: "write" });
  const pending = first.append!(entry.ino, fh, bytes("b")); await started;
  const queued = first.append!(entry.ino, fh, bytes("c"));
  try { await independent.append!(other.ino, oh, bytes("x")); assert.equal(calls, 2); assert.deepEqual(await readFuseFile(raw, "/a"), bytes("ax")); }
  finally { resume(); }
  try {
    await Promise.all([pending, queued]); assert.equal(calls, 3); assert.deepEqual(await readFuseFile(raw, "/a"), bytes("axbc"));
  } finally { await first.destroy(); await independent.destroy(); }
});

const guarded: Record<string, (fs: FuseFileSystem, options?: FsOptions) => Promise<unknown>> = {
  write: (fs, options) => writeFuseFile(fs, "/a", bytes("b"), options),
  append: (fs, options) => writeFuseFile(fs, "/a", bytes("b"), { ...options, flag: "a" }),
  copy: fs => createNodeFsBridge(fs).copyFile("/a", "/copy"),
  truncate: (fs, options) => setattrFusePath(fs, "/a", { size: 0n }, options),
  link: (fs, options) => linkFusePath(fs, "/a", "/link", options),
  symlink: (fs, options) => symlinkFusePath(fs, "/a", "/link", options),
};
for (const [name, operation] of Object.entries(guarded)) test(`quota census cap precedes guarded ${name} mutation`, async () => {
  const raw = createMemoryFuseFileSystem(); await writeFuseFile(raw, "/a", bytes("a"));
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 16, maxScanEntries: 0 });
  try {
    await assert.rejects(operation(quota), { code: "EFBIG" });
    assert.deepEqual(await readFuseFile(raw, "/a"), bytes("a"));
    assert.deepEqual((await readFuseDirectory(raw, "/")).map(entry => new TextDecoder().decode(entry.name)), ["a"]);
  } finally { await quota.destroy(); }
});

test("quota accepts safe-integer scan maxima without materializing large inputs", async () => {
  const raw = createMemoryFuseFileSystem(), quota = createQuotaFuseFileSystem(raw, { maxBytes: 2, maxScanEntries: Number.MAX_SAFE_INTEGER, maxScanDepth: Number.MAX_SAFE_INTEGER });
  try { await writeFuseFile(quota, "/a", bytes("a")); await writeFuseFile(quota, "/a", bytes("b"), { flag: "a" }); assert.deepEqual(await readFuseFile(raw, "/a"), bytes("ab")); }
  finally { await quota.destroy(); }
});

for (const mutation of ["grow", "shrink"] as const) test(`quota owns returned page entries when host metadata makes its reply ${mutation}`, async () => {
  const raw = createMemoryFuseFileSystem();
  for (const name of ["a", "b"]) await writeFuseFile(raw, "/" + name, bytes(name));
  const entries: FuseDirectoryEntry[] = ["a", "b"].map((name, index) => ({ name: bytes(name), type: "file", nextOffset: BigInt(index + 1) }));
  raw.readdir = async () => ({ entries, eof: true });
  const lookup = raw.lookup; let inspected = 0;
  raw.lookup = async (...args) => {
    const result = await lookup(...args);
    if (new TextDecoder().decode(args[1]) === "a") {
      if (mutation === "shrink") entries.pop();
      else entries.push({ get name() { inspected++; return bytes("missing"); }, type: "file", nextOffset: 3n });
    }
    return result;
  };
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 2, maxScanEntries: 2 });
  const file = await quota.lookup(quota.root, bytes("b")), fh = await quota.open(file.ino, { access: "write" });
  try {
    await assert.rejects(quota.append!(file.ino, fh, bytes("x")), FileSystemQuotaError);
    assert.equal(inspected, 0); assert.deepEqual(await readFuseFile(raw, "/b"), bytes("b"));
  } finally { await quota.destroy(); }
});

for (const operation of ["create", "write", "metadata"] as const) test(`quota forwards inherited cancellation during ${operation} with the remaining page allowance`, async () => {
  const raw = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal, readdir = raw.readdir;
  let calls = 0;
  raw.readdir = async (ino, dh, offset, maximum, controls) => {
    calls++; assert.equal(maximum, 2); controller.abort(false);
    assert.equal(controls?.signal?.aborted, true);
    return readdir(ino, dh, offset, maximum, controls);
  };
  class Options { get signal() { return signal; } }
  class CreateOptions extends Options { readonly flag = "wx" as const; }
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 8, maxScanEntries: 1 });
  try {
    await assert.rejects(operation === "create" ? quota.create!(quota.root, bytes("a"), new CreateOptions())
      : operation === "write" ? writeFuseFile(quota, "/a", bytes("a"), new Options())
      : quota.setattr!(quota.root, { mode: 0o700 }, undefined, new Options()), error => error === false);
    assert.equal(calls, 1);
    await assert.rejects(statFusePath(raw, "/a"), { code: "ENOENT" });
  }
  finally { await quota.destroy(); }
});

for (const reason of [false, 0, "", null]) test(`quota retains falsey stream cancellation ${String(reason)} and closes without a later chunk`, async () => {
  const raw = createMemoryFuseFileSystem(), controller = new AbortController(), quota = createQuotaFuseFileSystem(raw, { maxBytes: 8, maxScanEntries: 1 });
  let yielded = 0, closed = 0;
  const source = (async function* () { try { yielded++; yield bytes("a"); controller.abort(reason); yielded++; yield bytes("b"); yielded++; yield bytes("c"); } finally { closed++; } })();
  try {
    await assert.rejects(writeFuseFile(quota, "/file", source, { signal: controller.signal }), error => error === reason);
    assert.equal(yielded, 2); assert.equal(closed, 1); assert.deepEqual(await readFuseFile(raw, "/file"), bytes("a"));
  } finally { await quota.destroy(); }
});

test("quota preserves a scan refusal over source-return failure", async () => {
  const raw = createMemoryFuseFileSystem(), quota = createQuotaFuseFileSystem(raw, { maxBytes: 8, maxScanEntries: 0 });
  const cleanupFailure = new Error("source return failed"); let closed = 0;
  const source = (async function* () { yield bytes("a"); })(), closeSource = source.return.bind(source);
  source.return = async value => { await closeSource(value); closed++; throw cleanupFailure; };
  try {
    await assert.rejects(writeFuseFile(quota, "/file", source), { code: "EFBIG" });
    assert.equal(closed, 1); assert.deepEqual(await readFuseFile(raw, "/file"), bytes(""));
  } finally { await quota.destroy(); }
});
