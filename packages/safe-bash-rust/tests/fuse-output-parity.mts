import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { FsError } from "../../safe-fs/src/contracts/errors.js";
import { writeFuseFile, readFuseFile, openFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
import { createMountFuseFileSystem } from "../../safe-fs/src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../../safe-fs/src/fs/overlay/fuse.js";
const bytes = (value: string) => new TextEncoder().encode(value);
for (const row of readFileSync(new URL("./fixtures/fuse-output.tsv", import.meta.url), "utf8").trim().split("\n")) test(`shared runtime output: ${row}`, async () => {
  const [initial, flag, data, outcome, expected] = row.split("\t");
  const fs = createMemoryFuseFileSystem();
  if (initial !== "-") await writeFuseFile(fs, "/file", bytes(initial));
  try {
    const writing = writeFuseFile(fs, "/file", bytes(data === "-" ? "" : data), { flag: flag as "w" | "wx" | "a" | "ax" });
    if (outcome === "OK") await writing; else await assert.rejects(writing, { code: outcome });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes(expected === "-" ? "" : expected));
  } finally { await fs.destroy(); }
});

for (const capability of ["fsync", "write", "append"] as const) {
  for (const scenario of ["cancel", "mode", "unsupported"]) {
    test(`output admission precedes missing ${capability}: ${scenario}`, async () => {
      const raw = createMemoryFuseFileSystem();
      await writeFuseFile(raw, "/file", bytes("original"));
      const fs = { ...raw };
      delete fs[capability];
      let acquisitions = 0, pulls = 0;
      fs.open = async (...args) => { acquisitions++; return raw.open(...args); };
      fs.create = async (...args) => { acquisitions++; return raw.create!(...args); };
      const controller = new AbortController();
      const reason = new Error("caller cancelled output");
      if (scenario === "cancel") controller.abort(reason);
      try {
        for (const path of ["/file", "/missing"]) {
          const options = {
            flag: capability === "append" ? "a" as const : "w" as const,
            signal: controller.signal,
            ...(scenario === "mode" ? { mode: 0o10000 } : {}),
          };
          const source = { async *[Symbol.asyncIterator]() { pulls++; yield bytes("replacement"); } };
          for (const operation of ["open", "buffer", "stream"]) {
            const result = operation === "open"
              ? openFuseFile(fs, path, { ...options, writeOperation: capability === "append" ? "append" : "write", synchronization: "all" })
              : writeFuseFile(fs, path, operation === "buffer" ? bytes("replacement") : source, { ...options, flush: capability === "fsync" });
            await assert.rejects(result, error => scenario === "cancel" ? error === reason
              : error instanceof FsError && error.code === (scenario === "mode" ? "EINVAL" : "ENOTSUP"),
            `${capability}/${scenario}/${operation}/${path}`);
          }
        }
        assert.deepEqual(await readFuseFile(raw, "/file"), bytes("original"));
        await assert.rejects(raw.lookup(raw.root, bytes("missing")), { code: "ENOENT" });
        assert.equal(acquisitions, 0);
        assert.equal(pulls, 0);
      } finally { await raw.destroy(); }
    });
  }
}

test("invalid output modes preserve contents and do not create", async () => {
  for (const mode of [0o10000, 0o100644, 0xffffffff]) {
    for (const flag of ["w", "a", "wx", "ax"] as const) {
      for (const path of ["/file", "/missing"]) {
        const raw = createMemoryFuseFileSystem();
        await writeFuseFile(raw, "/file", bytes("original"));
        let creates = 0, releases = 0;
        const fs = { ...raw,
          async create(...args: Parameters<NonNullable<typeof raw.create>>) { creates++; return raw.create!(...args); },
          async release(...args: Parameters<typeof raw.release>) { releases++; return raw.release(...args); },
        };
        try {
          await assert.rejects(openFuseFile(fs, path, { mode, flag }), { code: "EINVAL" });
          assert.deepEqual(await readFuseFile(raw, "/file"), bytes("original"));
          await assert.rejects(raw.lookup(raw.root, bytes("missing")), { code: "ENOENT" });
          assert.equal(creates, 0);
          assert.equal(releases, 0);
        } finally { await raw.destroy(); }
      }
    }
  }
});

test("output follows missing link targets and retains the acquired inode", async () => {
  const fs = createMemoryFuseFileSystem();
  const dir = await fs.mkdir!(fs.root, bytes("dir"), 0o755); await fs.symlink!(fs.root, bytes("link"), bytes("dir/file"));
  try {
    await writeFuseFile(fs, "/link", bytes("old"), { mode: 0o600 });
    assert.deepEqual(await readFuseFile(fs, "/dir/file"), bytes("old"));
    assert.equal((await fs.lookup(dir.ino, bytes("file"))).attr.mode, 0o100600);
    const opened = await openFuseFile(fs, "/link", { flag: "a", access: "readwrite" });
    await fs.rename!(dir.ino, bytes("file"), fs.root, bytes("moved")); await writeFuseFile(fs, "/dir/file", bytes("replacement"));
    await fs.append!(opened.ino, opened.fh, bytes("+")); await opened.release();
    assert.deepEqual(await readFuseFile(fs, "/moved"), bytes("old+"));
    assert.deepEqual(await readFuseFile(fs, "/dir/file"), bytes("replacement"));
    await assert.rejects(openFuseFile(fs, "/link", { flag: "wx" }), { code: "EEXIST" });
    await assert.rejects(openFuseFile(fs, "/link", { flag: "w", noFollow: true }), { code: "ELOOP" });
  } finally { await fs.destroy(); }
});

test("root output follows open error precedence", async () => {
  const fs = createMemoryFuseFileSystem();
  await fs.mkdir!(fs.root, bytes("dir"), 0o755); await fs.symlink!(fs.root, bytes("root"), bytes("/"));
  try {
    for (const path of ["/", "/.", "/dir/..", "/root"]) {
      await assert.rejects(openFuseFile(fs, path, { flag: "w" }), { code: "EISDIR" });
      await assert.rejects(openFuseFile(fs, path, { flag: "wx" }), { code: "EEXIST" });
    }
  } finally { await fs.destroy(); }
});

test("cancelled output creation retires acquisitions and owned cleanup", async () => {
  for (const [flag, ownCleanup] of [["w", false], ["a", false], ["wx", false], ["ax", false], ["wx", true], ["ax", true]] as const) {
    const raw = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error("cancelled after creation");
    let releases = 0;
    const fs = { ...raw,
      async create(...args: Parameters<NonNullable<typeof raw.create>>) {
        const created = await raw.create!(...args);
        controller.abort(reason);
        return created;
      },
      async release(...args: Parameters<typeof raw.release>) {
        releases++;
        assert.equal(args[2]?.discard, true);
        return raw.release(...args);
      },
    };
    try {
      await assert.rejects(openFuseFile(fs, "/file", { flag, ownCleanup, signal: controller.signal }), error => error === reason);
      assert.equal(releases, 1);
      if (ownCleanup) await assert.rejects(raw.lookup(raw.root, bytes("file")), { code: "ENOENT" });
      else {
        const entry = await raw.lookup(raw.root, bytes("file"));
        assert.equal(entry.attr.size, 0n);
        await raw.forget(entry.ino, 1);
        await assert.rejects(raw.getattr(entry.ino), { code: "EBADF" });
      }
    } finally { await raw.destroy(); }
  }
});

test("acquired transfer hints bound output writes and appends", async () => {
  for (const flag of ["w", "a"] as const) {
    for (const [hint, type, expected] of [
      [undefined, "file", 65536], [0n, "file", 65536], [4096n, "file", 65536],
      [4194304n, "file", 4194304], [2n ** 64n - 1n, "file", 8388608],
      [4194304n, "character", 65536],
    ] as const) {
      const raw = createMemoryFuseFileSystem();
      await writeFuseFile(raw, "/file", new Uint8Array());
      const sizes: number[] = [];
      let releases = 0;
      const fs = { ...raw,
        async getattr(...args: Parameters<typeof raw.getattr>) {
          const stat = await raw.getattr(...args);
          if (args[1] === undefined) return stat;
          delete stat.preferredIoBlockSize;
          return { ...stat, type, ...(hint === undefined ? {} : { preferredIoBlockSize: hint }) };
        },
        async setattr(...args: Parameters<NonNullable<typeof raw.setattr>>) {
          const stat = await raw.setattr!(...args);
          delete stat.preferredIoBlockSize;
          return { ...stat, type, ...(hint === undefined ? {} : { preferredIoBlockSize: hint }) };
        },
        async write(...args: Parameters<typeof raw.write>) { sizes.push(args[3].length); return raw.write(...args); },
        async append(...args: Parameters<NonNullable<typeof raw.append>>) { sizes.push(args[2].length); return raw.append!(...args); },
        async release(...args: Parameters<typeof raw.release>) { releases++; return raw.release(...args); },
      };
      try {
        const input = new Uint8Array(expected + 1).fill(7);
        await writeFuseFile(fs, "/file", input, { flag });
        assert.deepEqual(sizes, [expected, 1], `hint ${hint}, type ${type}, flag ${flag}`);
        assert.deepEqual(await readFuseFile(raw, "/file"), input);
        assert.equal(releases, 1);
      } finally { await raw.destroy(); }
    }
  }
});

for (const flag of ["w", "a"] as const) for (const hint of [undefined, 4194304n]) test(`bounded ${flag} handles partial write counts (hint=${hint})`, async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/file", bytes("prefix"));
  const sizes: number[] = [];
  const fs = { ...raw,
    async getattr(...args: Parameters<typeof raw.getattr>) {
      const stat = await raw.getattr(...args);
      return hint === undefined || args[1] === undefined ? stat : { ...stat, preferredIoBlockSize: hint };
    },
    async setattr(...args: Parameters<NonNullable<typeof raw.setattr>>) {
      const stat = await raw.setattr!(...args);
      return hint === undefined ? stat : { ...stat, preferredIoBlockSize: hint };
    },
    async write(ino, fh, offset, chunk, controls) { sizes.push(chunk.length); return raw.write!(ino, fh, offset, chunk.subarray(0, 257), controls); },
    async append(ino, fh, chunk, controls) { sizes.push(chunk.length); return raw.append!(ino, fh, chunk.subarray(0, 257), controls); },
  };
  try {
    const input = Uint8Array.from({ length: 70000 }, (_, index) => index & 255);
    await writeFuseFile(fs, "/file", input, { flag });
    assert.deepEqual(await readFuseFile(fs, "/file"), flag === "a" ? new Uint8Array(Buffer.concat([bytes("prefix"), input])) : input);
    const maximum = hint === undefined ? 65536 : input.length;
    assert.equal(sizes[0], maximum); assert.ok(sizes.every(size => size <= maximum)); assert.ok(sizes.length > 2);
  } finally { await raw.destroy(); }
});

for (const flag of ["w", "a"] as const) test(`hinted ${flag} stops after a committed write when cancelled`, async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/file", new Uint8Array());
  const cancel = new AbortController();
  const reason = new Error("cancelled");
  const sizes: number[] = [];
  let releases = 0;
  const fs = { ...raw,
    async getattr(...args: Parameters<typeof raw.getattr>) {
      const stat = await raw.getattr(...args);
      return args[1] === undefined ? stat : { ...stat, preferredIoBlockSize: 4194304n };
    },
    async setattr(...args: Parameters<NonNullable<typeof raw.setattr>>) {
      return { ...await raw.setattr!(...args), preferredIoBlockSize: 4194304n };
    },
    async write(...args: Parameters<typeof raw.write>) {
      sizes.push(args[3].length); const result = await raw.write(...args); cancel.abort(reason); return result;
    },
    async append(...args: Parameters<NonNullable<typeof raw.append>>) {
      sizes.push(args[2].length); const result = await raw.append!(...args); cancel.abort(reason); return result;
    },
    async release(...args: Parameters<typeof raw.release>) { releases++; return raw.release(...args); },
  };
  try {
    await assert.rejects(writeFuseFile(fs, "/file", new Uint8Array(4194305).fill(7), { flag, signal: cancel.signal }), error => error === reason);
    assert.deepEqual(sizes, [4194304]);
    assert.deepEqual(await readFuseFile(raw, "/file"), new Uint8Array(4194304).fill(7));
    assert.equal(releases, 1);
  } finally { await raw.destroy(); }
});

for (const foreign of [false, true]) test(`refused first write owns only empty creation (foreign=${foreign})`, async () => {
  const raw = createMemoryFuseFileSystem();
  let calls = 0;
  const fs = { ...raw, async write() { calls++; if (foreign) await writeFuseFile(raw, "/file", bytes("foreign")); throw new FsError("ENOSPC"); } };
  try {
    await assert.rejects(writeFuseFile(fs, "/file", bytes("data")), { code: "ENOSPC" });
    assert.equal(calls, 1);
    if (foreign) assert.deepEqual(await readFuseFile(fs, "/file"), bytes("foreign"));
    else await assert.rejects(raw.lookup(raw.root, bytes("file")), { code: "ENOENT" });
  } finally { await raw.destroy(); }
});

test("ordinary streaming output applies backpressure and cancels pending input", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let pulled!: () => void;
  const pending = new Promise<void>(resolve => { pulled = resolve; });
  let calls = 0, closes = 0;
  const source = { [Symbol.asyncIterator]() { return {
    async next(): Promise<IteratorResult<Uint8Array>> {
      calls++;
      if (calls === 1) return { done: false, value: bytes("abc") };
      assert.deepEqual(await readFuseFile(fs, "/file"), bytes("abc"));
      pulled(); return new Promise(() => {});
    },
    async return() { closes++; return { done: true as const, value: undefined }; },
  }; } };
  const writing = writeFuseFile(fs, "/file", source, { signal: controller.signal, flag: "wx" });
  const failed = assert.rejects(writing, /cancelled/);
  await pending; controller.abort(new Error("cancelled")); await failed;
  assert.equal(calls, 2); assert.equal(closes, 1);
  assert.deepEqual(await readFuseFile(fs, "/file"), bytes("abc"));
  await fs.destroy();
});

for (const streaming of [false, true]) test(`cancellation during output flush skips synchronization (streaming=${streaming})`, async () => {
  const raw = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancelled during flush");
  const events: string[] = [];
  const fs = { ...raw,
    async flush(...args: Parameters<NonNullable<typeof raw.flush>>) {
      events.push("flush");
      await raw.flush!(...args);
      controller.abort(reason);
    },
    async fsync(...args: Parameters<NonNullable<typeof raw.fsync>>) { events.push("sync"); return raw.fsync!(...args); },
    async release(...args: Parameters<typeof raw.release>) {
      events.push("release");
      assert.equal(args[2]?.discard, true);
      return raw.release(...args);
    },
  };
  async function* source() { yield bytes("data"); }
  try {
    await assert.rejects(writeFuseFile(fs, "/file", streaming ? source() : bytes("data"), {
      flush: true, signal: controller.signal,
    }), error => error === reason);
    assert.deepEqual(events, ["flush", "release"]);
    assert.deepEqual(await readFuseFile(raw, "/file"), bytes("data"));
  } finally { await raw.destroy(); }
});

test("explicit output synchronization runs before release", async () => {
  const raw = createMemoryFuseFileSystem();
  const events: string[] = [];
  const fs = { ...raw,
    async fsync(...args: Parameters<NonNullable<typeof raw.fsync>>) { events.push("sync"); return raw.fsync!(...args); },
    async release(...args: Parameters<typeof raw.release>) { events.push("release"); return raw.release(...args); },
  };
  await writeFuseFile(fs, "/file", bytes("data"), { flush: true });
  assert.deepEqual(events, ["sync", "release"]);
  await raw.destroy();
});

test("successful streaming append consumes every chunk before synchronization", async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/file", bytes("prefix"));
  const events: string[] = [];
  const fs = { ...raw, async fsync(...args: Parameters<NonNullable<typeof raw.fsync>>) { events.push("sync"); return raw.fsync!(...args); } };
  async function* source() { yield bytes("abc"); yield bytes("+"); events.push("eof"); }
  await writeFuseFile(fs, "/file", source(), { flag: "a", flush: true });
  assert.deepEqual(events, ["eof", "sync"]);
  assert.deepEqual(await readFuseFile(raw, "/file"), bytes("prefixabc+"));
  await raw.destroy();
});

test("absent optional flush preserves a successful ordinary write", async () => {
  const raw = createMemoryFuseFileSystem();
  const fs = { ...raw, flush: undefined };
  await writeFuseFile(fs, "/file", bytes("data"), { flag: "wx" });
  assert.deepEqual(await readFuseFile(raw, "/file"), bytes("data"));
  await raw.destroy();
});
for (const existing of [false, true]) test(`unsupported sync has no effects (existing=${existing})`, async () => {
  const raw = createMemoryFuseFileSystem();
  if (existing) await writeFuseFile(raw, "/file", bytes("old"));
  const fs = { ...raw, fsync: undefined };
  await assert.rejects(writeFuseFile(fs, "/file", bytes("new"), { flush: true }), { code: "ENOTSUP" });
  const untouched = { [Symbol.asyncIterator]() { throw new Error("source must not be acquired"); } };
  await assert.rejects(writeFuseFile(fs, "/file", untouched, { flush: true }), { code: "ENOTSUP" });
  if (existing) assert.deepEqual(await readFuseFile(raw, "/file"), bytes("old"));
  else await assert.rejects(raw.lookup(raw.root, bytes("file")), { code: "ENOENT" });
  await raw.destroy();
});
test("ordinary create retains parent authority through ancestor rename", async () => {
  const raw = createMemoryFuseFileSystem();
  const dir = await raw.mkdir!(raw.root, bytes("dir"), 0o755);
  await raw.forget(dir.ino, 1);
  const fs = { ...raw, async create(...args: Parameters<NonNullable<typeof raw.create>>) {
    await raw.rename!(raw.root, bytes("dir"), raw.root, bytes("moved"));
    const replacement = await raw.mkdir!(raw.root, bytes("dir"), 0o755);
    await raw.forget(replacement.ino, 1);
    return raw.create!(...args);
  } };
  await writeFuseFile(fs, "/dir/file", bytes("data"));
  assert.deepEqual(await readFuseFile(raw, "/moved/file"), bytes("data"));
  await assert.rejects(readFuseFile(raw, "/dir/file"), { code: "ENOENT" });
  await raw.destroy();
});

for (const operation of ["create", "setattr", "lookup", "getattr"] as const) test(`output ${operation} failure yields to concurrent cancellation`, async () => {
  const raw = createMemoryFuseFileSystem();
  if (operation === "setattr" || operation === "getattr") await writeFuseFile(raw, "/file", bytes("old"));
  const cancel = new AbortController();
  let releases = 0;
  const fs = { ...raw,
    async lookup(...args: Parameters<typeof raw.lookup>) {
      if (operation === "lookup") { cancel.abort(); throw new FsError("EIO"); }
      return raw.lookup(...args);
    },
    async getattr(...args: Parameters<typeof raw.getattr>) {
      if (operation === "getattr") { cancel.abort(); throw new FsError("EIO"); }
      return raw.getattr(...args);
    },
    async create(...args: Parameters<NonNullable<typeof raw.create>>) {
      if (operation === "create") { cancel.abort(); throw new FsError("EIO"); }
      return raw.create!(...args);
    },
    async setattr(...args: Parameters<NonNullable<typeof raw.setattr>>) {
      if (operation === "setattr") { cancel.abort(); throw new FsError("EIO"); }
      return raw.setattr!(...args);
    },
    async release(...args: Parameters<typeof raw.release>) { releases++; return raw.release(...args); },
  };
  await assert.rejects(writeFuseFile(fs, "/file", bytes("new"), { signal: cancel.signal, flag: operation === "getattr" ? "a" : "w" }), { name: "AbortError" });
  assert.equal(releases, operation === "setattr" || operation === "getattr" ? 1 : 0);
  if (operation === "setattr" || operation === "getattr") assert.deepEqual(await readFuseFile(raw, "/file"), bytes("old"));
  else await assert.rejects(raw.lookup(raw.root, bytes("file")), { code: "ENOENT" });
  await raw.destroy();
});


test("output requests payload support before create or truncate", async () => {
  for (const flag of ["w", "a"] as const) for (const existing of [true, false]) for (const data of [bytes("new"), bytes("")]) {
    const fs = createMemoryFuseFileSystem(); if (existing) await writeFuseFile(fs, "/file", bytes("original"));
    let acquisitions = 0;
    const required = flag === "a" ? "append" : "write";
    const refusing = { ...fs,
      async open(ino, options) { if (options?.writeOperation === required) throw new FsError("ENOTSUP"); acquisitions++; return fs.open(ino, options); },
      async create(parent, name, options) { if (options?.writeOperation === required) throw new FsError("ENOTSUP"); acquisitions++; return fs.create!(parent, name, options); },
      async write() { throw new FsError("ENOTSUP"); }, async append() { throw new FsError("ENOTSUP"); },
    };
    try {
      await assert.rejects(writeFuseFile(refusing, "/file", data, { flag }), { code: "ENOTSUP" });
      if (existing) assert.deepEqual(await readFuseFile(fs, "/file"), bytes("original"));
      else await assert.rejects(fs.lookup(fs.root, bytes("file")), { code: "ENOENT" });
      assert.equal(acquisitions, 0);
      const source = { [Symbol.asyncIterator]() { return { async next() { assert.fail("source must not be pulled"); } }; } };
      await assert.rejects(writeFuseFile(refusing, "/file", source, { flag }), { code: "ENOTSUP" });
      assert.equal(acquisitions, 0);
    } finally { await fs.destroy(); }
  }
});


for (const view of ["direct", "mount", "overlay"]) test(`conditional truncation publishes before returning through ${view}`, async () => {
  for (const fail of [false, true]) {
    const raw = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(raw, "/file", bytes("original"));
    let pending: Parameters<NonNullable<typeof raw.setattr>> | undefined;
    let flushes = 0, releases = 0;
    const provider = { ...raw,
      async fileInfo(...args: Parameters<NonNullable<typeof raw.fileInfo>>) { return { ...await raw.fileInfo!(...args), publication: "conditional" as const }; },
      async setattr(...args: Parameters<NonNullable<typeof raw.setattr>>) {
        pending = args;
        return { ...await raw.getattr(args[0], args[2]), size: args[1].size! };
      },
      async flush() {
        flushes++;
        if (fail) throw new FsError("EAGAIN");
        if (pending) { await raw.setattr!(...pending); pending = undefined; }
      },
      async release(...args: Parameters<typeof raw.release>) { releases++; await raw.release(...args); },
    };
    const fs = view === "mount" ? createMountFuseFileSystem([{ path: "/", core: provider }])
      : view === "overlay" ? createOverlayFuseFileSystem({ lower, upper: provider }) : provider;
    try {
      const opening = openFuseFile(fs, "/file", { flag: "w" });
      if (fail) { await assert.rejects(opening, { code: "EAGAIN" }); assert.equal(releases, 1); }
      else {
        const file = await opening;
        assert.equal(file.attr.size, 0n);
        assert.deepEqual(await readFuseFile(raw, "/file"), new Uint8Array());
        await file.release();
      }
      assert.equal(flushes, 1);
      if (fail) assert.deepEqual(await readFuseFile(raw, "/file"), bytes("original"));
    } finally { await fs.destroy(); await raw.destroy(); await lower.destroy(); }
  }
});


for (const view of ["direct", "mount", "overlay"]) test(`conditional output keeps truncation and payload private through ${view}`, async () => {
  for (const flag of ["w", "a"] as const) for (const action of ["success", "source", "cancel", "flush"]) {
    const raw = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(raw, "/file", bytes("original"));
    const controller = new AbortController();
    const reason = new Error("cancelled producer");
    let truncation: Parameters<NonNullable<typeof raw.setattr>> | undefined;
    let payload = new Uint8Array();
    let flushes = 0, releases = 0;
    const provider = { ...raw,
      async fileInfo(...args: Parameters<NonNullable<typeof raw.fileInfo>>) { return { ...await raw.fileInfo!(...args), publication: "conditional" as const }; },
      async setattr(...args: Parameters<NonNullable<typeof raw.setattr>>) {
        truncation = args;
        return { ...await raw.getattr(args[0], args[2]), size: args[1].size! };
      },
      async write(...args: Parameters<NonNullable<typeof raw.write>>) {
        payload = new Uint8Array(args[3]);
        return payload.length;
      },
      async append(...args: Parameters<NonNullable<typeof raw.append>>) {
        payload = new Uint8Array(args[2]);
        return { count: payload.length };
      },
      async flush(...args: Parameters<NonNullable<typeof raw.flush>>) {
        flushes++;
        if (action === "flush") throw new FsError("EAGAIN");
        if (truncation) { await raw.setattr!(...truncation); truncation = undefined; }
        await raw.append!(args[0], args[1], payload);
        payload = new Uint8Array();
      },
      async release(...args: Parameters<typeof raw.release>) {
        releases++;
        assert.equal(args[2]?.discard === true, action !== "success");
        truncation = undefined;
        payload = new Uint8Array();
        await raw.release(...args);
      },
    };
    const fs = view === "mount" ? createMountFuseFileSystem([{ path: "/", core: provider }])
      : view === "overlay" ? createOverlayFuseFileSystem({ lower, upper: provider }) : provider;
    async function* source() {
      assert.deepEqual(await readFuseFile(raw, "/file"), bytes("original"));
      yield bytes("new");
      assert.deepEqual(await readFuseFile(raw, "/file"), bytes("original"));
      if (action === "source") throw new FsError("EIO");
      if (action === "cancel") controller.abort(reason);
    }
    try {
      const writing = writeFuseFile(fs, "/file", source(), { flag, signal: controller.signal });
      if (action === "success") await writing;
      else if (action === "source") await assert.rejects(writing, { code: "EIO" });
      else if (action === "flush") await assert.rejects(writing, { code: "EAGAIN" });
      else await assert.rejects(writing, error => error === reason);
      assert.equal(flushes, Number(action === "success" || action === "flush"));
      assert.equal(releases, 1);
      assert.deepEqual(await readFuseFile(raw, "/file"), bytes(action !== "success" ? "original" : flag === "w" ? "new" : "originalnew"));
    } finally { await fs.destroy(); await raw.destroy(); await lower.destroy(); }
  }
});

for (const view of ["direct", "mount", "overlay"]) test(`failed conditional open discards only private changes through ${view}`, async () => {
  for (const committed of [false, true]) {
    const raw = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(raw, "/file", bytes("original"));
    const controller = new AbortController();
    let pending: Parameters<NonNullable<typeof raw.setattr>> | undefined;
    let releases = 0;
    const provider = { ...raw,
      async fileInfo(...args: Parameters<NonNullable<typeof raw.fileInfo>>) { return { ...await raw.fileInfo!(...args), publication: "conditional" as const }; },
      async setattr(...args: Parameters<NonNullable<typeof raw.setattr>>) {
        pending = args;
        if (!committed) controller.abort(new Error("cancelled"));
        return { ...await raw.getattr(args[0], args[2]), size: 0n };
      },
      async flush() {
        if (pending) { await raw.setattr!(pending[0], pending[1], pending[2]); pending = undefined; }
        controller.abort(new Error("cancelled"));
      },
      async release(ino, fh, options?: { discard?: boolean }) {
        releases++;
        if (pending && !options?.discard) await raw.setattr!(pending[0], pending[1], pending[2]);
        pending = undefined;
        await raw.release(ino, fh);
      },
    };
    const fs = view === "mount" ? createMountFuseFileSystem([{ path: "/", core: provider }])
      : view === "overlay" ? createOverlayFuseFileSystem({ lower, upper: provider }) : provider;
    try {
      await assert.rejects(openFuseFile(fs, "/file", { flag: "w", signal: controller.signal }), /cancelled/);
      assert.equal(releases, 1);
      assert.deepEqual(await readFuseFile(raw, "/file"), committed ? new Uint8Array() : bytes("original"));
    } finally { await fs.destroy(); await raw.destroy(); await lower.destroy(); }
  }
});

for (const view of ["direct", "mount", "overlay"]) test(`failed output discards private payload through ${view}`, async () => {
  for (const action of ["flush", "write", "source", "cancel", "success", "committed"]) {
    const raw = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(raw, "/file", bytes("original"));
    const controller = new AbortController();
    let pending = new Uint8Array(), releases = 0;
    const provider = { ...raw,
      async fileInfo(...args: Parameters<NonNullable<typeof raw.fileInfo>>) { return { ...await raw.fileInfo!(...args), publication: "conditional" as const }; },
      async append(ino, fh, data: Uint8Array, options) {
        if (action === "committed") return raw.append!(ino, fh, data, options);
        if (action === "write" && pending.length) throw new FsError("ENOSPC");
        const count = action === "write" ? Math.min(2, data.length) : data.length;
        const position = 8n + BigInt(pending.length);
        pending = new Uint8Array([...pending, ...data.slice(0, count)]);
        if (action === "cancel") controller.abort(new Error("cancelled"));
        return { count, position };
      },
      async flush(ino, fh) {
        if (action === "flush") throw new FsError("EAGAIN");
        if (pending.length) await raw.append!(ino, fh, pending);
        pending = new Uint8Array();
      },
      async release(ino, fh, options?: { discard?: boolean }) {
        releases++;
        if (pending.length && !options?.discard) await raw.append!(ino, fh, pending);
        pending = new Uint8Array();
        await raw.release(ino, fh);
      },
    };
    const fs = view === "mount" ? createMountFuseFileSystem([{ path: "/", core: provider }])
      : view === "overlay" ? createOverlayFuseFileSystem({ lower, upper: provider }) : provider;
    async function* source() { yield bytes("private"); throw new FsError("EIO"); }
    try {
      const result = writeFuseFile(fs, "/file", ["source", "committed"].includes(action) ? source() : bytes("private"), { flag: "a", signal: controller.signal });
      if (action === "success") await result; else await assert.rejects(result);
      assert.equal(releases, 1);
      assert.deepEqual(await readFuseFile(raw, "/file"), bytes(["success", "committed"].includes(action) ? "originalprivate" : "original"), `${view}/${action}`);
    } finally { await fs.destroy(); await raw.destroy(); await lower.destroy(); }
  }
});

for (const view of ["mount", "overlay"]) test(`view destruction discards private writes but explicit release publishes through ${view}`, async () => {
  for (const action of ["destroy", "release"]) {
    const raw = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(raw, "/file", bytes("original"));
    let pending = new Uint8Array(), releases = 0;
    const provider = { ...raw,
      async append(_ino, _fh, data: Uint8Array) { pending = data.slice(); return { count: data.length, position: 8n }; },
      async release(ino, fh, options?: { discard?: boolean }) {
        releases++;
        if (pending.length && !options?.discard) await raw.append!(ino, fh, pending);
        pending = new Uint8Array(); await raw.release(ino, fh);
      },
    };
    const fs = view === "mount" ? createMountFuseFileSystem([{ path: "/", core: provider }])
      : createOverlayFuseFileSystem({ lower, upper: provider });
    try {
      const entry = await fs.lookup(fs.root, bytes("file"));
      const fh = await fs.open(entry.ino, { access: "write", writeOperation: "append" });
      await fs.append!(entry.ino, fh, bytes("private")); await fs.forget(entry.ino, 1);
      if (action === "release") await fs.release(entry.ino, fh);
      await fs.destroy();
      assert.equal(releases, 1);
      assert.deepEqual(await readFuseFile(raw, "/file"), bytes(action === "release" ? "originalprivate" : "original"));
    } finally { await fs.destroy(); await raw.destroy(); await lower.destroy(); }
  }
});
