import { writeFuseFile } from "../../src/fs/fuse-runtime.js";
import { mkdirFusePath, symlinkFusePath, removeFusePath, linkFusePath } from "../../src/fs/fuse-path-mutations.js";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, readFile, readdir, readlink, open, stat, lstat, writeFile } from "node:fs/promises";
import { resolve, relative } from "node:path";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../../src/fs/fuse-scoped.js";
import { mountFuseFileSystem } from "../../src/node/fuse.js";
import { createNodeFsBridge } from "../../src/node/filesystem.js";
import { createWebDavFuseFileSystem } from "../../src/fs/webdav/webdav.js";
import { MockDav } from "../migration/fs/webdav/mock.js";

const testRoot = process.env.SAFE_FS_KERNEL_TEST_ROOT;
if (!testRoot) throw new Error("Run the explicit test:kernel-fuse command");
await promisify(execFile)("cc", ["-O2", "-Wall", "-Wextra", "-Werror", fileURLToPath(new URL("./fixtures/kernel-dir-client.c", import.meta.url)), "-o", resolve(testRoot, "dir-client")]);

for (const wrapped of [false, true]) {
  for (const [oldLength, newLength] of [[65537, 32771], [17, 65537], [31, 0], [31, 31]] as const) {
    test(`kernel WebDAV ${wrapped ? "quota+scope" : "direct"} replacement ${oldLength} to ${newLength} retains readers`, { timeout: 10000 }, async () => {
      const directory = await mkdtemp(resolve(testRoot, "mount-"));
      const mock = new MockDav();
      const base = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: mock.fetch });
      const writer = createNodeFsBridge(base);
      const quota = wrapped ? createQuotaFuseFileSystem(base, { maxOpenFiles: 3, maxBytes: 1048576 }) : undefined;
      const core = quota ? scopeFuseFileSystem(quota, () => {}, new AbortController().signal) : base;
      const old = Buffer.alloc(oldLength, 17), fresh = Buffer.alloc(newLength, oldLength === newLength ? 17 : 83);
      await writer.writeFile("/file", old);
      const mount = await mountFuseFileSystem(core, directory);
      try {
        const reader = await open(directory + "/file", "r");
        try {
          const original = await reader.stat();
          const first = Buffer.alloc(3);
          assert.equal((await reader.read(first, 0, first.length, null)).bytesRead, first.length);
          await writer.writeFile("/file", fresh);
          assert.equal((await reader.stat()).size, oldLength);
          assert.equal((await stat(directory + "/file")).size, newLength);
          assert.deepEqual(await readFile(directory + "/file"), fresh);
          assert.equal((await reader.stat()).ino, original.ino);
          assert.equal((await reader.stat()).size, oldLength);
          const rest: Buffer[] = [first];
          for (;;) {
            const chunk = Buffer.alloc(4093);
            const { bytesRead } = await reader.read(chunk, 0, chunk.length, null);
            if (!bytesRead) break;
            rest.push(chunk.subarray(0, bytesRead));
          }
          assert.deepEqual(Buffer.concat(rest), old);
          await reader.close();
          assert.equal((await stat(directory + "/file")).size, newLength);
          assert.deepEqual(await readFile(directory + "/file"), fresh);
        } finally { await reader.close(); }
      } finally {
        await mount.destroy(); await quota?.destroy(); await base.destroy();
        await rm(directory, { recursive: true });
      }
    });
  }

  test(`kernel WebDAV ${wrapped ? "quota+scope" : "direct"} bindings share live identity across replacement`, { timeout: 10000 }, async () => {
    const directory = await mkdtemp(resolve(testRoot, "mount-"));
    const mock = new MockDav();
    mock.files.set("/file", Buffer.from("original"));
    const base = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: async (url, init) => {
      const requested = new URL(url), alias = requested.pathname === "/dav/alias";
      if (alias) requested.pathname = "/dav/file";
      const response = await mock.fetch(requested.href, init);
      return alias && init.method === "PROPFIND"
        ? new Response((await response.text()).replaceAll("/dav/file", "/dav/alias"), { status: response.status, headers: response.headers })
        : response;
    } });
    const quota = wrapped ? createQuotaFuseFileSystem(base, { maxOpenFiles: 3, maxBytes: 1048576 }) : undefined;
    const core = quota ? scopeFuseFileSystem(quota, () => {}, new AbortController().signal) : base;
    const mount = await mountFuseFileSystem(core, directory);
    try {
      const reader = await open(directory + "/alias", "r");
      try {
        const original = await reader.stat();
        assert.equal((await stat(directory + "/file")).ino, original.ino);
        mock.files.set("/file", Buffer.from("replacement"));
        // The canonical alias still exists, but its retained ETag is stale.
        const [file, alias] = await Promise.all([stat(directory + "/file"), stat(directory + "/alias")]);
        assert.equal(file.ino, alias.ino);
        assert.notEqual(file.ino, original.ino);
        assert.equal(file.size, 11);
        assert.deepEqual(await readFile(directory + "/file"), Buffer.from("replacement"));
        assert.deepEqual(await reader.readFile(), Buffer.from("original"));
        await reader.close();
        // Retiring the old inode must not evict the replacement's identity.
        assert.equal((await stat(directory + "/file")).ino, file.ino);
        assert.equal((await stat(directory + "/alias")).ino, file.ino);
        assert.deepEqual(await readFile(directory + "/alias"), Buffer.from("replacement"));
      } finally { await reader.close(); }
    } finally {
      await mount.destroy(); await quota?.destroy(); await base.destroy();
      await rm(directory, { recursive: true });
    }
  });
}

for (const kind of ["memory", "overlay-upper", "overlay-lower"] as const) test(`kernel ${kind} retains partial allocation blocks`, { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const memory = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
  const core = kind === "overlay-upper" ? createOverlayFuseFileSystem({ upper: memory, lower: empty })
    : kind === "overlay-lower" ? createOverlayFuseFileSystem({ upper: empty, lower: memory }) : memory;
  const sizes = [0, 1, 511, 512, 513, 4095, 4096, 4097];
  for (const size of sizes) await writeFuseFile(memory, "/file-" + size, new Uint8Array(size).fill(42));
  const mount = await mountFuseFileSystem(core, directory);
  try {
    for (const size of sizes) {
      const path = directory + "/file-" + size;
      const info = await stat(path, { bigint: true });
      assert.equal(info.size, BigInt(size));
      assert.equal(info.blocks, BigInt(Math.ceil(size / 512)));
      assert.deepEqual(await readFile(path), Buffer.alloc(size, 42));
    }
  } finally {
    await mount.destroy(); await memory.destroy(); await empty.destroy();
    await rm(directory, { recursive: true });
  }
});

for (const kind of ["overlay-lower", "scoped-overlay-lower", "quota-overlay-lower"]) {
  test(`kernel ${kind} fstat retains lower metadata after copy-up`, { timeout: 10000 }, async () => {
    const directory = await mkdtemp(resolve(testRoot, "mount-"));
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", new TextEncoder().encode("abc"));
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    const core = kind.startsWith("scoped") ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
      : kind.startsWith("quota") ? createQuotaFuseFileSystem(overlay, { maxBytes: 1024 }) : overlay;
    const mount = await mountFuseFileSystem(core, directory);
    try {
      const retained = await open(directory + "/file", "r");
      try {
        await createNodeFsBridge(core).truncate("/file", 0);
        // No fresh path lookup or open before fstat: Linux need not supply fh.
        assert.equal((await retained.stat()).size, 3);
        assert.equal((await stat(directory + "/file")).size, 0);
        const current = await open(directory + "/file", "r");
        try {
          assert.notEqual((await current.stat()).ino, (await retained.stat()).ino);
          assert.equal((await current.stat()).size, 0);
          assert.equal((await retained.stat()).size, 3);
          assert.equal((await retained.readFile()).toString(), "abc");
          assert.equal((await current.readFile()).length, 0);
        } finally { await current.close(); }
      } finally { await retained.close(); }
    } finally {
      await mount.destroy(); await upper.destroy(); await lower.destroy();
      await rm(directory, { recursive: true });
    }
  });

  for (const withReader of [true, false]) test(`kernel ${kind} O_PATH metadata survives ${withReader ? "the last reader closing" : "copy-up without any reader"}`, { timeout: 10000 }, async () => {
    const directory = await mkdtemp(resolve(testRoot, "mount-"));
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", new TextEncoder().encode("abc"));
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    const core = kind.startsWith("scoped") ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
      : kind.startsWith("quota") ? createQuotaFuseFileSystem(overlay, { maxBytes: 1024 }) : overlay;
    const mount = await mountFuseFileSystem(core, directory);
    try {
      const reader = withReader ? await open(directory + "/file", "r") : undefined;
      // Linux O_PATH pins a lookup without issuing FUSE_OPEN or FUSE_RELEASE.
      const metadata = await open(directory + "/file", 0o10000000);
      try {
        const original = await metadata.stat();
        await createNodeFsBridge(core).truncate("/file", 0);
        assert.equal((await metadata.stat()).size, 3);
        await reader?.close();
        assert.equal((await metadata.stat()).ino, original.ino);
        assert.equal((await metadata.stat()).size, 3);
        const fresh = await stat(directory + "/file");
        assert.equal(fresh.size, 0);
        assert.notEqual(fresh.ino, original.ino);
        await createNodeFsBridge(lower).truncate("/file", 2);
        assert.equal((await metadata.stat()).size, 2);
      } finally { await reader?.close(); await metadata.close(); }
    } finally {
      await mount.destroy(); await upper.destroy(); await lower.destroy();
      await rm(directory, { recursive: true });
    }
  });
}

for (const layer of ["upper", "lower"] as const) test(`kernel overlay ${layer} hardlinks share an inode and retain open aliases`, { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const core = createOverlayFuseFileSystem({ upper, lower });
  const backing = layer === "upper" ? core : lower;
  await writeFuseFile(backing, "/file", new TextEncoder().encode("linked content"));
  await linkFusePath(backing, "/file", "/alias");
  let retained = 0;
  const lookup = core.lookup, forget = core.forget;
  core.lookup = async (...args) => { const entry = await lookup(...args); retained++; return entry; };
  core.forget = async (ino, count) => { await forget(ino, count); retained -= count; };
  const mount = await mountFuseFileSystem(core, directory);
  try {
    const [original, alias] = await Promise.all([lstat(directory + "/file"), lstat(directory + "/alias")]);
    assert.equal(original.ino, alias.ino);
    assert.equal(original.nlink, 2);
    assert.equal(alias.nlink, 2);
    assert.deepEqual({ retained }, { retained: 1 });
    const fd = await open(directory + "/alias", "r");
    try {
      await removeFusePath(backing, "/file");
      assert.equal((await lstat(directory + "/alias")).ino, original.ino);
      assert.equal((await lstat(directory + "/alias")).nlink, 1);
      assert.equal((await readFile(directory + "/alias")).toString(), "linked content");
      await removeFusePath(backing, "/alias");
      await assert.rejects(lstat(directory + "/alias"), { code: "ENOENT" });
      await writeFuseFile(layer === "upper" ? upper : lower, "/file", new TextEncoder().encode("replacement"));
      assert.notEqual((await lstat(directory + "/file")).ino, original.ino);
      assert.equal((await fd.stat()).nlink, 0);
      assert.equal((await fd.readFile()).toString(), "linked content");
    } finally { await fd.close(); }
    await removeFusePath(backing, "/file");
    await assert.rejects(lstat(directory + "/file"), { code: "ENOENT" });
    for (let attempt = 0; attempt < 50 && retained !== 0; attempt++) await delay(10);
    assert.equal(retained, 0, "all canonical lookups must retire after invalidation and close");
  } finally {
    await mount.destroy();
    await upper.destroy(); await lower.destroy();
    await rm(directory, { recursive: true });
  }
});

test("kernel reads and directories are served by the actual memory core", { timeout: 15000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/file", new TextEncoder().encode("hello kernel"));
  await symlinkFusePath(fs, "dir/file", "/link");
  const mount = await mountFuseFileSystem(fs, directory);
  try {
    assert.deepEqual((await readdir(directory)).sort(), ["dir", "link"]);
    assert.equal((await readFile(directory + "/dir/file")).toString(), "hello kernel");
    assert.equal(await readlink(directory + "/link"), "dir/file");
    assert.equal((await readFile(directory + "/link")).toString(), "hello kernel");
    assert.equal((await stat(directory + "/dir/file", { bigint: true })).size, 12n);
    const fd = await open(directory + "/dir/file", "r");
    try {
      const bytes = Buffer.alloc(6);
      assert.equal((await fd.read(bytes, 0, 6, 6)).bytesRead, 6);
      assert.equal(bytes.toString(), "kernel");
      await removeFusePath(fs, "/dir/file");
      assert.equal((await fd.read(bytes, 0, 6, 6)).bytesRead, 6);
      assert.equal(bytes.toString(), "kernel");
    } finally { await fd.close(); }
    await assert.rejects(writeFile(directory + "/new", "no"), { code: "EROFS" });
  } finally {
    await mount.destroy();
    await rm(directory, { recursive: true });
  }
  await assert.rejects(fs.getattr(fs.root), { code: "EBADF" });
});

import { spawn } from "node:child_process";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
const execute = promisify(execFile);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const deadline = async <T>(promise: Promise<T>, ms = 3000): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("deadline")), ms); })]); }
  finally { clearTimeout(timer!); }
};
function deferred<T = void>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

for (const kind of ["memory", "scoped", "quota", "overlay-upper", "overlay-lower"]) {
  test(`kernel ${kind} lists dot entries in empty directories`, { timeout: 10000 }, async () => {
    const directory = await mkdtemp(resolve(testRoot, "mount-"));
    const memory = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/empty");
    const core = kind === "scoped" ? scopeFuseFileSystem(memory, () => {}, new AbortController().signal)
      : kind === "quota" ? createQuotaFuseFileSystem(memory, { maxBytes: 1024 })
      : kind === "overlay-upper" ? createOverlayFuseFileSystem({ upper: memory, lower: empty })
      : kind === "overlay-lower" ? createOverlayFuseFileSystem({ upper: empty, lower: memory }) : memory;
    const mount = await mountFuseFileSystem(core, directory);
    try {
      const { stdout, stderr } = await execute("ls", ["-a", directory + "/empty"], { env: { ...process.env, LC_ALL: "C" } });
      assert.equal(stdout, ".\n..\n");
      assert.equal(stderr, "");
      assert.equal((await stat(directory + "/empty/.")).isDirectory(), true);
      assert.equal((await stat(directory + "/empty/..")).isDirectory(), true);
    } finally {
      await mount.destroy(); await memory.destroy(); await empty.destroy();
      await rm(directory, { recursive: true });
    }
  });
}

test("kernel seekdir revisits a high-bit backend cookie", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  for (const name of ["a", "b", "c"]) await writeFuseFile(fs, "/" + name, new Uint8Array());
  const backing = fs;
  const high = 1n << 63n;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "readdir") return async (ino: any, dh: any, offset: bigint, count: number, options: any) => {
      const page = await target.readdir(ino, dh, offset === 0n ? 0n : offset - high, count, options);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, nextOffset: entry.nextOffset + high })) };
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  try {
    const { stdout } = await execute(resolve(testRoot, "dir-client"), [directory]).catch(error => {
      error.message += "\\n" + error.stdout; throw error;
    });
    const result = JSON.parse(stdout);
    assert.equal(result.second, result.again);
    assert.equal(result.seekErrno, 0);
  } finally { await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("getattr accepts a retained directory descriptor", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  const mount = await mountFuseFileSystem(fs, directory);
  try {
    const fd = await open(directory + "/dir", "r");
    try { assert.equal((await fd.stat()).isDirectory(), true); } finally { await fd.close(); }
  } finally { await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("an interrupted late open releases its acquired handle once", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("data"));
  const backing = fs, admitted = deferred(), allow = deferred(), aborted = deferred(), released = deferred();
  let releases = 0, child: ReturnType<typeof spawn> | undefined;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "open") return async (ino: any, options: any) => {
      const handle = await target.open(ino, options);
      options.signal.addEventListener("abort", () => aborted.resolve(), { once: true });
      admitted.resolve();
      await allow.promise;
      return handle;
    };
    if (key === "release") return async (ino: any, handle: any) => {
      releases++; await target.release(ino, handle); released.resolve();
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  try {
    child = spawn("python3", ["-c", "import sys; open(sys.argv[1], 'rb').read()", directory + "/file"], { stdio: "ignore" });
    const exited = new Promise(resolve => child!.once("exit", resolve));
    await deadline(admitted.promise);
    child.kill("SIGKILL");
    await deadline(aborted.promise);
    allow.resolve();
    await deadline(exited);
    await deadline(released.promise);
    assert.equal(releases, 1);
  } finally { child?.kill("SIGKILL"); allow.resolve(); await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("interrupt already delivered by the kernel prevents backend admission", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/cancel-before-dispatch", new Uint8Array());
  const backing = fs;
  let lookups = 0;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "lookup") return async (...args: Parameters<typeof target.lookup>) => {
      lookups++; return target.lookup(...args);
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  try {
    const child = spawn("python3", ["-c",
      "import os,signal,sys; signal.signal(signal.SIGALRM, signal.SIG_DFL); signal.setitimer(signal.ITIMER_REAL, .1); os.stat(sys.argv[1])",
      directory + "/cancel-before-dispatch"], { stdio: "ignore" });
    const exited = new Promise<{ signal: string | null }>(resolve => child.once("exit", (_, signal) => resolve({ signal })));
    // Block only for a bounded interval; the native receiver keeps processing interrupts.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    assert.equal((await deadline(exited)).signal, "SIGALRM");
    await delay(50);
    assert.equal(lookups, 0);
  } finally { await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("annotated traversal-domain entries fail closed and release their lookup", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  const backing = fs;
  let acquired = 0, forgotten = 0;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "lookup") return async (...args: Parameters<typeof target.lookup>) => {
      const entry = await target.lookup(...args); acquired++; return { ...entry, boundary: target.root };
    };
    if (key === "forget") return async (...args: Parameters<typeof target.forget>) => { forgotten += args[1]; return target.forget(...args); };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  try { await assert.rejects(stat(directory + "/file"), { code: "ENOTSUP" }); }
  finally { await mount.destroy(); await rm(directory, { recursive: true }); }
  assert.ok(acquired > 0);
  assert.equal(forgotten, acquired);
});

import { mkdir, unlink, rename, symlink, chmod, link } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { openRealFuseFileSystem } from "../../src/fs/real/fuse.js";

test("concurrent same-process real clients do not exhaust the backend worker pool", { timeout: 15000 }, async () => {
  const base = await mkdtemp(resolve(testRoot, "real-pool-"));
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  await writeFile(base + "/file", "value");
  const core = await openRealFuseFileSystem(base);
  const mount = await mountFuseFileSystem(core, directory);
  try {
    assert.equal((await stat(directory + "/file")).size, 5);
    // At least as many clients as libuv workers: every worker can be waiting
    // for a FUSE reply while the backend still needs to perform host I/O.
    const concurrency = Math.max(4, Number(process.env.UV_THREADPOOL_SIZE ?? 4));
    for (const count of [concurrency, concurrency * 2, 64]) {
      const work = Promise.allSettled(Array.from({ length: count }, async () => {
        assert.equal((await stat(directory + "/file")).size, 5);
        assert.equal(await readFile(directory + "/file", "utf8"), "value");
        assert.deepEqual(await readdir(directory), ["file"]);
      }));
      try {
        const results = await deadline(work, 5000);
        for (const result of results) {
          if (result.status === "rejected") throw result.reason;
        }
      } catch (error) {
        // Unmount before awaiting stalled clients so a regression cleans up.
        await mount.destroy();
        await work;
        throw error;
      }
    }
  } finally {
    await mount.destroy();
    await core.destroy();
    await rm(directory, { recursive: true });
    await rm(base, { recursive: true });
  }
});

test("actual retained real core preserves raw names, aliases, ranges and revocation", { timeout: 10000 }, async () => {
  const base = await mkdtemp(resolve(testRoot, "real-"));
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const raw = Buffer.concat([Buffer.from(base + "/"), Buffer.from([0x66, 0xff, 0x65])]);
  await writeFile(raw, "raw bytes");
  await writeFile(base + "/file", "before");
  await link(base + "/file", base + "/alias");
  await mkdir(base + "/dir");
  await writeFile(base + "/dir/child", "child");
  await symlink("file", base + "/link");
  const core = await openRealFuseFileSystem(base);
  const mount = await mountFuseFileSystem(core, directory);
  try {
    const names = await readdir(directory, { encoding: "buffer" });
    assert.ok(names.some(name => name.equals(Buffer.from([0x66, 0xff, 0x65]))));
    assert.equal((await readFile(Buffer.concat([Buffer.from(directory + "/"), Buffer.from([0x66, 0xff, 0x65])]))).toString(), "raw bytes");
    const original = await stat(directory + "/file", { bigint: true });
    assert.equal((await stat(directory + "/alias", { bigint: true })).ino, original.ino);
    assert.equal(await readlink(directory + "/link"), "file");
    const fd = await open(directory + "/file", "r");
    try {
      await rename(base + "/file", base + "/moved");
      await writeFile(base + "/file", "decoy");
      const bytes = Buffer.alloc(6);
      await fd.read(bytes, 0, 6, 0);
      assert.equal(bytes.toString(), "before");
      assert.equal((await readFile(directory + "/file")).toString(), "decoy");
      await unlink(base + "/moved");
      await unlink(base + "/alias");
      await fd.read(bytes, 0, 6, 0);
      assert.equal(bytes.toString(), "before");
    } finally { await fd.close(); }
    await chmod(base + "/file", 0);
    await assert.rejects(readFile(directory + "/file"), { code: "EACCES" });
    await chmod(base + "/file", 0o600);
    assert.equal((await readFile(directory + "/file")).toString(), "decoy");
  } finally {
    await mount.destroy();
    await rm(directory, { recursive: true });
    await rm(base, { recursive: true });
  }
});

test("destroy detaches pending kernel requests and retires late acquisitions", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  const backing = fs, admitted = deferred(), allow = deferred();
  let releases = 0, destroys = 0;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "open") return async (...args: Parameters<typeof target.open>) => {
      const handle = await target.open(...args);
      admitted.resolve(); await allow.promise;
      return handle;
    };
    if (key === "release") return async (...args: Parameters<typeof target.release>) => {
      releases++; return target.release(...args);
    };
    if (key === "destroy") return async () => { destroys++; return target.destroy(); };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  const reading = readFile(directory + "/file");
  void reading.catch(() => {});
  try {
    await deadline(admitted.promise);
    const first = mount.destroy();
    assert.equal(mount.destroy(), first);
    let settled = false;
    void first.then(() => { settled = true; });
    await waitUnmounted(directory);
    assert.equal(settled, false);
    assert.deepEqual(await readdir(directory), []);
    allow.resolve();
    await deadline(first);
    await assert.rejects(reading);
    assert.equal(releases, 1);
    assert.equal(destroys, 1);
  } finally { allow.resolve(); await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("forced worker teardown unmounts and closes native descriptors", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const before = new Set(await readdir("/proc/self/fd"));
  const worker = new Worker(new URL("./fixtures/kernel-worker.mjs", import.meta.url), { workerData: { directory } });
  let terminated = false;
  try {
    await deadline(new Promise<void>((resolve, reject) => {
      worker.once("message", () => resolve()); worker.once("error", reject);
    }));
    assert.equal((await readFile(directory + "/file")).toString(), "worker");
    // A different JS thread can serve synchronous clients in this same process.
    assert.equal(readFileSync(directory + "/file", "utf8"), "worker");
    await worker.terminate(); terminated = true;
    await waitUnmounted(directory);
    assert.deepEqual(await readdir(directory), []);
  } finally { if (!terminated) await worker.terminate(); await rm(directory, { recursive: true }); }
  await delay(30);
  const after = await readdir("/proc/self/fd");
  const newLinks = await Promise.all(after.filter(fd => !before.has(fd)).map(fd => readlink("/proc/self/fd/" + fd).catch(() => "")));
  assert.equal(newLinks.filter(path => path === "/dev/fuse").length, 0);
});

for (const [phase, delayed] of [
  ["sockets", false], ["spawn", false], ["spawn", true],
  ["handoff", false], ["descriptor", false], ["ready", false],
] as const) {
  test(`worker startup cancellation at ${phase}${delayed ? " with delayed owner" : ""} releases mount, owner and descriptors`, { timeout: 10000 }, async () => {
    const directory = await mkdtemp(resolve(testRoot, "mount-"));
    const siblingDirectory = await mkdtemp(resolve(testRoot, "sibling-"));
    const siblingFs = createMemoryFuseFileSystem();
    await writeFuseFile(siblingFs, "/file", new TextEncoder().encode("sibling"));
    const sibling = await mountFuseFileSystem(siblingFs, siblingDirectory);
    const descriptors = async () => {
      const entries = await Promise.all((await readdir("/proc/self/fd")).map(async fd => {
        try { return [fd, await readlink("/proc/self/fd/" + fd)] as const; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }));
      return entries.filter(entry => entry !== undefined);
    };
    const before = await descriptors();
    const worker = new Worker(new URL("./fixtures/kernel-startup-worker.mjs", import.meta.url),
      { workerData: { directory, phase, delayed } });
    let owner: number | undefined, terminated = false;
    const ownerAlive = async () => {
      if (owner === undefined) return false;
      try {
        // Node closes the Worker's child watcher during termination. An exited
        // child may await reaping even though all its resources are released.
        const status = await readFile("/proc/" + owner + "/stat", "utf8");
        return status.slice(status.lastIndexOf(")") + 2).split(" ")[0] !== "Z";
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return false; }
    };
    try {
      await deadline(new Promise<void>((resolve, reject) => {
        worker.on("message", message => {
          if (message.owner !== undefined) owner = message.owner;
          if (message.phase === phase) resolve();
        });
        worker.once("error", reject);
        worker.once("exit", code => reject(new Error("Startup worker exited: " + code)));
      }));
      await deadline(worker.terminate()); terminated = true;
      // Include delayed startup, but keep the original reproducer's 1.8s bound.
      const until = performance.now() + 1800;
      let added;
      do {
        added = (await descriptors()).filter(([fd, target]) => !before.some(([oldFd, oldTarget]) => fd === oldFd && target === oldTarget));
        if (!await mountedAt(directory) && !await ownerAlive() && added.length === 0) break;
        await delay(10);
      } while (performance.now() < until);
      assert.equal(await mountedAt(directory), false, "Worker left its startup mount");
      assert.equal(await ownerAlive(), false, "Worker left its detached mount owner running");
      assert.deepEqual(added, [], "Worker leaked startup descriptors");
      assert.equal(await readFile(siblingDirectory + "/file", "utf8"), "sibling");
      assert.equal(await mountedAt(siblingDirectory), true, "Worker removed a sibling mount");
    } finally {
      if (!terminated) await worker.terminate();
      if (await ownerAlive()) process.kill(owner!, "SIGKILL");
      if (await mountedAt(directory)) await execute("/usr/bin/fusermount3", ["-uz", "--", directory]);
      await sibling.destroy();
      await rm(directory, { recursive: true });
      await rm(siblingDirectory, { recursive: true });
    }
  });
}

test("mount startup failure destroys the exclusively owned core", { timeout: 10000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  let destroyed = 0;
  const wrapped = new Proxy(core, { get(target, key) {
    if (key === "destroy") return async () => { destroyed++; return target.destroy(); };
    return Reflect.get(target, key);
  } });
  await assert.rejects(mountFuseFileSystem(wrapped, resolve(testRoot, "missing/mount")));
  assert.equal(destroyed, 1);
  await assert.rejects(core.getattr(core.root), { code: "EBADF" });
});

test("concurrent reads do not serialize through a filesystem-wide lock", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new TextEncoder().encode("a"));
  await writeFuseFile(fs, "/b", new TextEncoder().encode("b"));
  const backing = fs, both = deferred(), allow = deferred();
  let active = 0, maximum = 0;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "read") return async (...args: Parameters<typeof target.read>) => {
      active++; maximum = Math.max(maximum, active);
      if (active === 2) both.resolve();
      try { await allow.promise; return await target.read(...args); } finally { active--; }
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  const reads = Promise.all([readFile(directory + "/a"), readFile(directory + "/b")]);
  void reads.catch(() => {});
  try {
    await deadline(both.promise);
    allow.resolve();
    assert.deepEqual((await reads).map(bytes => bytes.toString()), ["a", "b"]);
    assert.ok(maximum >= 2);
  } finally { allow.resolve(); await mount.destroy(); await rm(directory, { recursive: true }); }
});

import { opendir } from "node:fs/promises";

test("async recursive opendir refuses serving-thread descent without deadlocking", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir/nested", { recursive: true });
  await writeFuseFile(fs, "/dir/nested/file", new TextEncoder().encode("nested"));
  await writeFuseFile(fs, "/file", new TextEncoder().encode("root"));
  const mount = await mountFuseFileSystem(fs, directory);
  try {
    // The maintained runner's external watchdog also bounds a blocked JS thread.
    await assert.rejects(async () => {
      const dir = await opendir(directory, { recursive: true, bufferSize: 1 });
      for await (const entry of dir) assert.ok(entry.name);
    }, { code: "ENOTSUP" });
    const flat = [];
    for await (const entry of await opendir(directory, { bufferSize: 1 })) flat.push(entry.name);
    assert.deepEqual(flat.sort(), ["dir", "file"]);
    assert.equal(await readFile(directory + "/dir/nested/file", "utf8"), "nested");
    const child = await execute(process.execPath, ["--input-type=module", "-e", `
      import { opendir } from "node:fs/promises";
      import { relative, join } from "node:path";
      const root = process.argv[1];
      const entries = [];
      for await (const entry of await opendir(root, { recursive: true, bufferSize: 1 }))
        entries.push(relative(root, join(entry.parentPath, entry.name)));
      console.log(JSON.stringify(entries.sort()));
    `, directory], { timeout: 5000 });
    assert.deepEqual(JSON.parse(child.stdout), ["dir", "dir/nested", "dir/nested/file", "file"]);
  } finally {
    await mount.destroy();
    await rm(directory, { recursive: true });
  }
  assert.equal(await mountedAt(directory), false);
  await assert.rejects(fs.getattr(fs.root), { code: "EBADF" });
});

test("real directory continuation survives ancestor rename and buffer truncation", { timeout: 10000 }, async () => {
  const base = await mkdtemp(resolve(testRoot, "real-"));
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  await mkdir(base + "/parent");
  await mkdir(base + "/parent/dir");
  const names = Array.from({ length: 180 }, (_, i) => String(i).padStart(3, "0") + "x".repeat(190));
  await Promise.all(names.map(name => writeFile(base + "/parent/dir/" + name, "")));
  const core = await openRealFuseFileSystem(base);
  const mount = await mountFuseFileSystem(core, directory);
  try {
    const dir = await opendir(directory + "/parent/dir", { bufferSize: 1 });
    try {
      const first = await dir.read();
      assert.ok(first);
      await rename(base + "/parent", base + "/moved");
      await mkdir(base + "/parent");
      await mkdir(base + "/parent/dir");
      await writeFile(base + "/parent/dir/decoy", "");
      const seen = [first.name];
      for (;;) { const entry = await dir.read(); if (!entry) break; seen.push(entry.name); }
      assert.deepEqual(seen.sort(), names.sort());
      assert.equal(new Set(seen).size, 180);
    } finally { await dir.close(); }
  } finally { await mount.destroy(); await rm(directory, { recursive: true }); await rm(base, { recursive: true }); }
});

test("destroy cleans an open descriptor even when the kernel sends no release", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("held"));
  const backing = fs;
  let token: any, handle: any, destroys = 0;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "open") return async (...args: Parameters<typeof target.open>) => {
      token = args[0]; handle = await target.open(...args); return handle;
    };
    if (key === "destroy") return async () => { destroys++; return target.destroy(); };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  const fd = await open(directory + "/file", "r");
  try {
    await mount.destroy();
    assert.equal(destroys, 1);
    await assert.rejects(backing.read(token, handle, 0n, 1), { code: "EBADF" });
  } finally {
    await fd.close().catch(error => { assert.equal(error.code, "ENOTCONN"); });
    await mount.destroy(); await rm(directory, { recursive: true });
  }
});

test("failed late-acquisition cleanup is reported once by memoized destruction", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  const backing = fs, admitted = deferred(), allow = deferred();
  const failure = new Error("release failed");
  let releases = 0;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "open") return async (...args: Parameters<typeof target.open>) => {
      const handle = await target.open(...args); admitted.resolve(); await allow.promise; return handle;
    };
    if (key === "release") return async (...args: Parameters<typeof target.release>) => {
      releases++; await target.release(...args); throw failure;
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  const reading = readFile(directory + "/file");
  void reading.catch(() => {});
  try {
    await deadline(admitted.promise);
    const destruction = mount.destroy();
    void destruction.catch(() => {});
    allow.resolve();
    await assert.rejects(destruction, error => error === failure);
    assert.equal(mount.destroy(), destruction);
    assert.equal(releases, 1);
    await assert.rejects(reading);
  } finally { allow.resolve(); await mount.destroy().catch(() => {}); await rm(directory, { recursive: true }); }
});

test("repeated mounts leave no FUSE descriptor or mount behind", { timeout: 10000 }, async () => {
  const before = await Promise.all((await readdir("/proc/self/fd")).map(fd => readlink("/proc/self/fd/" + fd).catch(() => "")));
  for (let i = 0; i < 12; i++) {
    const directory: string = await mkdtemp(resolve(testRoot, "mount-"));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array([i]));
    const mount = await mountFuseFileSystem(fs, directory);
    try { assert.equal((await readFile(directory + "/file"))[0], i); }
    finally { await mount.destroy(); await rm(directory, { recursive: true }); }
  }
  const after = await Promise.all((await readdir("/proc/self/fd")).map(fd => readlink("/proc/self/fd/" + fd).catch(() => "")));
  assert.equal(after.filter(path => path === "/dev/fuse").length, before.filter(path => path === "/dev/fuse").length);
});

import { createHash } from "node:crypto";
import { createServer } from "node:net";

test("kernel mmap fills short backend reads instead of terminating with SIGBUS", { timeout: 10000 }, async () => {
  const base = await mkdtemp(resolve(testRoot, "real-"));
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const bytes = Buffer.from(Array.from({ length: 300000 }, (_, index) => index % 251));
  await writeFile(base + "/file", bytes);
  const mount = await mountFuseFileSystem(await openRealFuseFileSystem(base), directory);
  try {
    const { stdout } = await execute("python3", ["-c",
      "import mmap,hashlib,sys; f=open(sys.argv[1],'rb'); m=mmap.mmap(f.fileno(),0,flags=mmap.MAP_PRIVATE,prot=mmap.PROT_READ); print(hashlib.sha256(m).hexdigest()); m.close(); f.close()",
      directory + "/file"]);
    assert.equal(stdout.trim(), createHash("sha256").update(bytes).digest("hex"));
  } finally { await mount.destroy(); await rm(directory, { recursive: true }); await rm(base, { recursive: true }); }
});

test("ordinary reads fill short backend chunks through exact EOF", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem(), bytes = new TextEncoder().encode("short chunks must not discard this suffix");
  await writeFuseFile(fs, "/file", bytes);
  const backing = fs;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "read") return (ino: any, handle: any, offset: bigint, size: number, options: any) =>
      target.read(ino, handle, offset, Math.min(size, 7), options);
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  try { assert.deepEqual(await readFile(directory + "/file"), Buffer.from(bytes)); }
  finally { await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("directory listing preserves FIFO and socket types without opening them", { timeout: 10000 }, async () => {
  const base = await mkdtemp(resolve(testRoot, "real-"));
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  await execute("mkfifo", [base + "/pipe"]);
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(relative(process.cwd(), base) + "/socket", resolve); });
  const mount = await mountFuseFileSystem(await openRealFuseFileSystem(base), directory);
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    assert.equal(entries.find(entry => entry.name === "pipe")?.isFIFO(), true);
    assert.equal(entries.find(entry => entry.name === "socket")?.isSocket(), true);
  } finally {
    await mount.destroy(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true }); await rm(base, { recursive: true });
  }
});

test("release errors ignored by the kernel remain visible through destroy", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", new Uint8Array());
  const backing = fs, failure = new Error("kernel release failed"), released = deferred();
  const core = new Proxy(backing, { get(target, key) {
    if (key === "release") return async (...args: Parameters<typeof target.release>) => {
      await target.release(...args); released.resolve(); throw failure;
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  try {
    await readFile(directory + "/file");
    await released.promise;
    await assert.rejects(mount.destroy(), error => error === failure);
  } finally { await mount.destroy().catch(() => {}); await rm(directory, { recursive: true }); }
});

function largeDirectoryCore(count: number) {
  const fs = createMemoryFuseFileSystem(), backing = fs, high = 1n << 63n;
  return new Proxy(backing, { get(target, key) {
    if (key === "readdir") return async (ino: any, dh: any, offset: bigint, maximum: number, options: any) => {
      await target.getattr(ino, undefined, options);
      const start = Number(offset === 0n ? 0n : offset - high);
      const end = Math.min(count, start + maximum);
      return { entries: Array.from({ length: end - start }, (_, index) => ({
        name: new TextEncoder().encode(String(start + index).padStart(8, "0")),
        type: "file" as const, nextOffset: high + BigInt(start + index + 1),
      })), eof: end === count };
    };
    return Reflect.get(target, key);
  } });
}

test("old high-bit cookies replay after checkpoint eviction", { timeout: 15000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const mount = await mountFuseFileSystem(largeDirectoryCore(200000), directory);
  try {
    const { stdout } = await execute(resolve(testRoot, "dir-client"), [directory, "scan"]);
    const result = JSON.parse(stdout);
    assert.equal(result.count, 200000);
    assert.equal(result.second, result.again);
    assert.equal(result.seekErrno, 0);
  } finally { await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("a live 200k-entry directory retains bounded cookie state", { timeout: 20000 }, async () => {
  assert.equal(typeof global.gc, "function", "kernel conformance requires --expose-gc");
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const mount = await mountFuseFileSystem(largeDirectoryCore(200000), directory);
  const dir = await opendir(directory);
  try {
    global.gc!();
    const before = process.memoryUsage().heapUsed;
    let count = 0;
    while (await dir.read()) count++;
    assert.equal(count, 200000);
    global.gc!();
    const retained = process.memoryUsage().heapUsed - before;
    assert.ok(retained < 8 * 1024 * 1024, "directory retained " + retained + " bytes");
  } finally { await dir.close(); await mount.destroy(); await rm(directory, { recursive: true }); }
});

import childProcess from "node:child_process";
const mountLines = async () => (await readFile("/proc/self/mountinfo", "utf8")).split("\n");
const mountedAt = async (path: string) => (await mountLines()).some(line => line.split(" ")[4] === path);
async function waitUnmounted(path: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (!await mountedAt(path)) return;
    await delay(10);
  }
  assert.fail("Lifetime owner left a mounted path: " + path);
}
async function startLifetimeChild(directory: string, sentinel?: string) {
  const child = childProcess.fork(new URL("./fixtures/kernel-lifetime.mjs", import.meta.url), [directory, ...(sentinel === undefined ? [] : [sentinel])],
    { execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let stderr = "";
  child.stderr!.on("data", chunk => { stderr += chunk; });
  const ended = new Promise(resolve => child.once("exit", (code, signal) => resolve({ code, signal })));
  try {
    await deadline(new Promise<void>((resolve, reject) => {
      child.once("message", () => resolve());
      child.once("error", reject);
      child.once("exit", () => reject(new Error("Lifetime child failed: " + stderr)));
    }));
  } catch (error) {
    child.kill("SIGKILL");
    if (child.pid !== undefined) await ended;
    throw error;
  }
  return { child, ended };
}
for (const failure of ["deadline", "error"] as const) {
  test("lifetime readiness " + failure + " terminates and reaps its child", { timeout: 10000 }, async context => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"],
      { stdio: ["ignore", "ignore", "pipe", "ipc"] });
    const ended = new Promise(resolve => child.once("exit", resolve));
    try {
      await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
      context.mock.method(childProcess, "fork", () => child);
      context.mock.timers.enable({ apis: ["setTimeout"] });
      const error = new Error("readiness failed");
      const rejected = assert.rejects(startLifetimeChild(testRoot!), reason => {
        if (failure === "error") assert.equal(reason, error);
        else assert.equal((reason as Error).message, "deadline");
        return true;
      });
      if (failure === "deadline") context.mock.timers.tick(3000);
      else child.emit("error", error);
      await rejected;
      assert.equal(child.signalCode, "SIGKILL", "readiness must not reject before the child is reaped");
      assert.throws(() => process.kill(child.pid!, 0), { code: "ESRCH" });
    } finally {
      child.kill("SIGKILL");
      await ended;
    }
  });
}
test("lifetime readiness preserves spawn failure without waiting for an exit", { timeout: 10000 }, async context => {
  const child = spawn(resolve(testRoot!, "missing-lifetime-executable"), [],
    { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  context.mock.method(childProcess, "fork", () => child);
  await assert.rejects(startLifetimeChild(testRoot!), { code: "ENOENT" });
  assert.equal(child.pid, undefined);
});
for (const mode of ["normal", "exit", "throw", "SIGTERM", "SIGHUP", "SIGKILL"]) {
  test("lifetime owner unmounts after " + mode, { timeout: 10000 }, async () => {
    const directory = await mkdtemp(resolve(testRoot, "mount-"));
    const { child, ended } = await startLifetimeChild(directory);
    try {
      assert.equal(await readFile(directory + "/file", "utf8"), "data");
      child.send(mode);
      await deadline(ended);
      await waitUnmounted(directory);
    } finally {
      child.kill("SIGKILL");
      if (await mountedAt(directory)) await execute("/usr/bin/fusermount3", ["-uz", "--", directory]);
      await rm(directory, { recursive: true });
    }
  });
}
test("lifetime owner follows a moved mount and preserves a reused pathname", { timeout: 10000 }, async () => {
  const parent = await mkdtemp(resolve(testRoot, "mount-"));
  const original = parent + "/point", moved = parent + "-moved";
  await mkdir(original);
  const first = await startLifetimeChild(original);
  let second: Awaited<ReturnType<typeof startLifetimeChild>> | undefined;
  try {
    await rename(parent, moved);
    await mkdir(parent); await mkdir(original);
    second = await startLifetimeChild(original);
    first.child.send("normal");
    await deadline(first.ended);
    assert.equal(await mountedAt(moved + "/point"), false, "moved mount must be unmounted");
    assert.equal(await readFile(original + "/file", "utf8"), "data", "replacement mount remains live");
    second.child.send("normal");
    await deadline(second.ended);
    await waitUnmounted(original);
  } finally {
    first.child.kill("SIGKILL"); second?.child.kill("SIGKILL");
    for (const path of [original, moved + "/point"]) {
      if (await mountedAt(path)) await execute("/usr/bin/fusermount3", ["-uz", "--", path]);
    }
    await rm(parent, { recursive: true }); await rm(moved, { recursive: true });
  }
});
test("lifetime owner inherits only its mount lifetime socket", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const sentinelPath = resolve(testRoot, "descriptor-sentinel");
  await writeFile(sentinelPath, "private");
  const sentinel = await open(sentinelPath, "r");
  const { child, ended } = await startLifetimeChild(directory, sentinelPath);
  try {
    const children = (await readFile("/proc/" + child.pid + "/task/" + child.pid + "/children", "utf8")).trim().split(/\s+/);
    assert.equal(children.length, 1);
    const ownerPid = children[0];
    const targets = await Promise.all((await readdir("/proc/" + ownerPid + "/fd")).map(fd =>
      readlink("/proc/" + ownerPid + "/fd/" + fd).catch(() => "")));
    assert.equal(targets.some(target => target === sentinelPath), false);
    assert.equal(targets.some(target => target === "/dev/fuse"), false, "owner relinquished the FUSE descriptor");
    child.send("normal"); await deadline(ended);
    await waitUnmounted(directory);
    await assert.rejects(readFile("/proc/" + ownerPid + "/status"), { code: "ENOENT" });
  } finally {
    child.kill("SIGKILL");
    await sentinel.close(); await rm(sentinelPath);
    if (await mountedAt(directory)) await execute("/usr/bin/fusermount3", ["-uz", "--", directory]);
    await rm(directory, { recursive: true });
  }
});

test("kernel byte buffers do not rewind a linear ordinal directory backend", { timeout: 15000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const count = 100000, high = 1n << 63n, backing = largeDirectoryCore(count);
  let position = 0, rawReads = 0, rewinds = 0, calls = 0;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "readdir") return async (ino: any, dh: any, offset: bigint, maximum: number, options: any) => {
      calls++;
      const start = Number(offset === 0n ? 0n : offset - high);
      if (start < position) { rewinds++; position = 0; }
      rawReads += start - position;
      const page = await target.readdir(ino, dh, offset, maximum, options);
      rawReads += page.entries.length;
      position = start + page.entries.length;
      return page;
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  try {
    assert.equal((await readdir(directory)).length, count);
    assert.equal(rewinds, 0, "packed-prefix overfetch caused a linear rewind");
    assert.equal(rawReads, count);
    assert.ok(calls < 1000, "excessive tiny pages: " + calls);
  } finally { await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("kernel forget after namespace invalidation releases retained lookup references", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const fs = createMemoryFuseFileSystem(), backing = fs;
  await writeFuseFile(fs, "/file", new TextEncoder().encode("held"));
  let forgotten = 0;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "forget") return async (ino: any, count: number) => { forgotten += count; await target.forget(ino, count); };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  try {
    assert.equal((await stat(directory + "/file")).size, 4);
    await removeFusePath(fs, "/file");
    await assert.rejects(stat(directory + "/file"), { code: "ENOENT" });
    for (let attempt = 0; attempt < 50 && forgotten === 0; attempt++) await delay(10);
    assert.ok(forgotten > 0, "kernel never delivered FORGET after invalidating its dentry");
  } finally { await mount.destroy(); await rm(directory, { recursive: true }); }
});

async function lifetimeOwnerPid(childPid: number): Promise<number> {
  const pids = (await readFile("/proc/" + childPid + "/task/" + childPid + "/children", "utf8")).trim().split(/\s+/);
  for (const pid of pids) {
    const command = (await readFile("/proc/" + pid + "/cmdline", "utf8").catch(() => "")).split("\0");
    if (command[1]?.endsWith("/owner.mjs") || command[2] === "--safe-fs-mount-owner") return Number(pid);
  }
  throw new Error("Missing lifetime owner");
}
for (const signal of ["SIGTERM", "SIGHUP", "SIGINT", "SIGKILL"] as const) {
  test("owner " + signal + " preserves service or triggers checked host cleanup", { timeout: 10000 }, async () => {
    const directory = await mkdtemp(resolve(testRoot, "mount-"));
    const { child, ended } = await startLifetimeChild(directory);
    try {
      process.kill(await lifetimeOwnerPid(child.pid!), signal);
      if (signal === "SIGKILL") {
        await waitUnmounted(directory);
        child.kill("SIGKILL");
      } else {
        await delay(20);
        assert.equal(await readFile(directory + "/file", "utf8"), "data");
        child.send("normal");
      }
      await deadline(ended);
      await waitUnmounted(directory);
    } finally {
      child.kill("SIGKILL");
      if (await mountedAt(directory)) await execute("/usr/bin/fusermount3", ["-uz", "--", directory]);
      await rm(directory, { recursive: true });
    }
  });
}
test("simultaneous host and owner TERM still unmounts", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const { child, ended } = await startLifetimeChild(directory);
  try {
    process.kill(await lifetimeOwnerPid(child.pid!), "SIGTERM");
    child.kill("SIGTERM");
    await deadline(ended);
    await waitUnmounted(directory);
  } finally {
    child.kill("SIGKILL");
    if (await mountedAt(directory)) await execute("/usr/bin/fusermount3", ["-uz", "--", directory]);
    await rm(directory, { recursive: true });
  }
});
test("checked cleanup rejects a hidden mount and preserves its topmost replacement", { timeout: 10000 }, async context => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const lower = await mountFuseFileSystem(createMemoryFuseFileSystem(), directory);
  const upperFs = createMemoryFuseFileSystem();
  await writeFuseFile(upperFs, "/top", new TextEncoder().encode("still live"));
  let upper: Awaited<ReturnType<typeof mountFuseFileSystem>> | undefined;
  try {
    try { upper = await mountFuseFileSystem(upperFs, directory); }
    catch (error) {
      if (error instanceof Error && error.message.includes("helper status 256")) { context.skip("fusermount3 refuses stacking on a read-only mount"); return; }
      throw error;
    }
    await assert.rejects(lower.destroy(), /hidden|lifetime owner/);
    assert.equal(await readFile(directory + "/top", "utf8"), "still live");
  } finally {
    await upper?.destroy();
    await lower.destroy().catch(() => {});
    if (await mountedAt(directory)) await execute("/usr/bin/fusermount3", ["-uz", "--", directory]);
    await rm(directory, { recursive: true });
  }
});

for (const size of [4096, 2048, 1024, 280]) {
  test("getdents64 buffer " + size + " replays only a bounded authority-checked page", { timeout: 15000 }, async () => {
    const directory = await mkdtemp(resolve(testRoot, "mount-"));
    const count = 20000, high = 1n << 63n, backing = largeDirectoryCore(count);
    let position = 0, rawReads = 0, rewinds = 0, validations = 0;
    const core = new Proxy(backing, { get(target, key) {
      if (key === "readdir") return async (ino: any, dh: any, offset: bigint, maximum: number, options: any) => {
        if (maximum === 0) { await target.getattr(ino, undefined, options); validations++; return { entries: [], eof: false }; }
        const start = Number(offset === 0n ? 0n : offset - high);
        if (start < position) { rewinds++; position = 0; }
        rawReads += start - position;
        const page = await target.readdir(ino, dh, offset, maximum, options);
        rawReads += page.entries.length; position = start + page.entries.length;
        return page;
      };
      return Reflect.get(target, key);
    } });
    const mount = await mountFuseFileSystem(core, directory);
    try {
      const { stdout } = await execute(resolve(testRoot, "dir-client"), [directory, String(size)]);
      assert.deepEqual(JSON.parse(stdout), { count, errno: 0 });
      assert.equal(rewinds, 0);
      assert.equal(rawReads, count);
      if (size < 4096) assert.ok(validations > 0);
    } finally { await mount.destroy(); await rm(directory, { recursive: true }); }
  });
}
test("small-buffer replay rejects a revoked directory before serving cached entries", { timeout: 15000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const backing = largeDirectoryCore(20000);
  let revoked = false, validated = false;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "readdir") return async (ino: any, dh: any, offset: bigint, maximum: number, options: any) => {
      if (maximum === 0) {
        validated = true;
        if (revoked) throw Object.assign(new Error("grant revoked"), { code: "EACCES" });
        return { entries: [], eof: false };
      }
      return target.readdir(ino, dh, offset, maximum, options);
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  const child = spawn(resolve(testRoot, "dir-client"), [directory, "280", "pause"], { stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  const ended = new Promise(resolve => child.once("exit", resolve));
  try {
    await deadline(new Promise<void>((resolve, reject) => {
      child.stdout.on("data", bytes => { output += bytes; if (output.includes("ready\n")) resolve(); });
      child.once("error", reject);
    }));
    revoked = true; child.stdin.end("x");
    assert.equal(await deadline(ended), 0);
    const result = JSON.parse(output.trim().split("\n").at(-1)!);
    assert.equal(result.errno, 13);
    assert.ok(result.count < 20);
    assert.equal(validated, true);
  } finally { child.kill("SIGKILL"); await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("owner startup is bounded even when the helper stops before readiness", { timeout: 14000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  let acquired: Awaited<ReturnType<typeof mountFuseFileSystem>> | undefined;
  const pending = mountFuseFileSystem(createMemoryFuseFileSystem(), directory);
  void pending.then(value => { acquired = value; }, () => {});
  let owner: number | undefined;
  try {
    for (let attempt = 0; attempt < 100 && owner === undefined; attempt++) {
      try { owner = await lifetimeOwnerPid(process.pid); } catch { await delay(1); }
    }
    assert.ok(owner, "owner was not spawned");
    process.kill(owner, "SIGSTOP");
    await assert.rejects(pending, { code: "ETIMEDOUT" });
    await waitUnmounted(directory);
    await assert.rejects(readFile("/proc/" + owner + "/status"), { code: "ENOENT" });
  } finally {
    if (owner !== undefined) { try { process.kill(owner, "SIGCONT"); } catch { /* The owner may already have exited. */ } }
    await acquired?.destroy();
    await rm(directory, { recursive: true });
  }
});
test("native descriptor receipt rejects an empty ready socket without blocking", async () => {
  const binding = await (await import("#safe-fs-native-seek")).loadBinding() as unknown as import("../../src/native/loader.js").NativeKernelBinding;
  const pair = binding.socketPair();
  try { assert.throws(() => binding.receiveDescriptor(pair[0]), /did not provide a descriptor/); }
  finally { for (const fd of pair) binding.closeDescriptor(fd); }
});
test("mount owner cleans up when readiness delivery fails with its lifetime socket still open", { timeout: 10000 }, async () => {
  const loader = await import("#safe-fs-native-seek");
  const binding = await loader.loadBinding() as unknown as import("../../src/native/loader.js").NativeKernelBinding;
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const nonce = (await import("node:crypto")).randomBytes(16).toString("hex");
  const pair = binding.socketPair();
  const owner = spawn(process.execPath, ["--import", new URL("./fixtures/kernel-owner-disconnect.mjs", import.meta.url).href,
    fileURLToPath(loader.kernelMountOwnerEntry), "--safe-fs-mount-owner", directory, nonce],
  { stdio: ["ignore", "ignore", "pipe", pair[1], "ipc"] });
  let stderr = "";
  owner.stderr!.on("data", chunk => { stderr += chunk; });
  const ended = new Promise<number | null>((resolve, reject) => { owner.once("exit", resolve); owner.once("error", reject); });
  binding.closeDescriptor(pair[1]);
  try {
    // Discard the transferred FUSE fd without attaching a session. Keeping it
    // queued would retain an unserved kernel connection independently of owner
    // cleanup. The lifetime socket remains open throughout this assertion.
    let descriptor: number | undefined;
    for (let attempt = 0; attempt < 100 && descriptor === undefined; attempt++) {
      try { descriptor = binding.receiveDescriptor(pair[0]); }
      catch { await delay(10); }
    }
    assert.notEqual(descriptor, undefined, "Owner did not transfer its mount descriptor");
    binding.closeDescriptor(descriptor!);
    assert.equal(await deadline(ended), 0, stderr);
    assert.equal(stderr, "");
    assert.equal(await mountedAt(directory), false, "Undelivered readiness left an owned mount");
  } finally {
    owner.kill("SIGKILL");
    await ended;
    binding.closeDescriptor(pair[0]);
    if (await mountedAt(directory)) await execute("/usr/bin/fusermount3", ["-uz", "--", directory]);
    await rm(directory, { recursive: true });
  }
});
test("revocation rejects an unserved long-name tail from the retained backing page", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const backing = largeDirectoryCore(20000);
  let revoked = false, positive = 0, validated = false;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "readdir") return async (ino: any, dh: any, offset: bigint, maximum: number, options: any) => {
      if (maximum === 0) {
        validated = true;
        if (revoked) throw Object.assign(new Error("grant revoked"), { code: "EACCES" });
        return { entries: [], eof: false };
      }
      positive++;
      const page = await target.readdir(ino, dh, offset, maximum, options);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Buffer.concat([entry.name, Buffer.alloc(160, 120)]) })) };
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  const child = spawn(resolve(testRoot, "dir-client"), [directory, "4096", "pause"], { stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  const ended = new Promise(resolve => child.once("exit", resolve));
  try {
    await deadline(new Promise<void>((resolve, reject) => {
      child.stdout.on("data", bytes => { output += bytes; if (output.includes("ready\n")) resolve(); });
      child.once("error", reject);
    }));
    revoked = true; child.stdin.end("x");
    assert.equal(await deadline(ended), 0);
    const result = JSON.parse(output.trim().split("\n").at(-1)!);
    assert.equal(result.errno, 13);
    assert.ok(result.count < 128);
    assert.equal(positive, 1);
    assert.equal(validated, true);
  } finally { child.kill("SIGKILL"); await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("an interrupted directory reply does not commit its retained lookahead page", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const backing = largeDirectoryCore(2000), admitted = deferred(), release = deferred();
  let first = true, starts = 0;
  const core = new Proxy(backing, { get(target, key) {
    if (key === "readdir") return async (ino: any, dh: any, offset: bigint, maximum: number, options: any) => {
      if (maximum === 0) return { entries: [], eof: false };
      if (offset === 0n) starts++;
      if (first) {
        first = false; admitted.resolve(); await release.promise;
        return target.readdir(ino, dh, offset, maximum);
      }
      return target.readdir(ino, dh, offset, maximum, options);
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  const child = spawn(resolve(testRoot, "dir-client"), [directory, "280", "interrupt"], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", bytes => { output += bytes; });
  const ended = new Promise(resolve => child.once("exit", resolve));
  try {
    await deadline(admitted.promise);
    child.kill("SIGUSR1");
    await delay(20);
    release.resolve();
    assert.equal(await deadline(ended), 0);
    assert.deepEqual(JSON.parse(output), { count: 2000, errno: 0 });
    assert.ok(starts >= 2, "interrupted page was reused without a fresh backend read");
  } finally { release.resolve(); child.kill("SIGKILL"); await mount.destroy(); await rm(directory, { recursive: true }); }
});

test("retained directory names snapshot Buffer-backed backend pages", { timeout: 10000 }, async () => {
  const directory = await mkdtemp(resolve(testRoot, "mount-"));
  const backing = largeDirectoryCore(2000), borrowed: Buffer[] = [];
  const core = new Proxy(backing, { get(target, key) {
    if (key === "readdir") return async (ino: any, dh: any, offset: bigint, maximum: number, options: any) => {
      if (maximum === 0) return { entries: [], eof: false };
      const page = await target.readdir(ino, dh, offset, maximum, options);
      return { ...page, entries: page.entries.map(entry => {
        const name = Buffer.from(entry.name); borrowed.push(name); return { ...entry, name };
      }) };
    };
    return Reflect.get(target, key);
  } });
  const mount = await mountFuseFileSystem(core, directory);
  const child = spawn(resolve(testRoot, "dir-client"), [directory, "280", "pause"], { stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  const ended = new Promise(resolve => child.once("exit", resolve));
  try {
    await deadline(new Promise<void>((resolve, reject) => {
      child.stdout.on("data", bytes => { output += bytes; if (output.includes("ready\n")) resolve(); });
      child.once("error", reject);
    }));
    for (const bytes of borrowed) bytes.fill(120);
    child.stdin.end("x");
    assert.equal(await deadline(ended), 0);
    assert.deepEqual(JSON.parse(output.trim().split("\n").at(-1)!), { count: 2000, errno: 0 });
  } finally { child.kill("SIGKILL"); await mount.destroy(); await rm(directory, { recursive: true }); }
});

for (const kind of ["memory", "overlay-upper", "overlay-lower", "native"]) {
  for (const limit of [1, 4]) for (const distinct of [false, true]) {
    test(`kernel ${kind} reader quota ${limit} / distinct ${distinct} returns capacity on close`, { timeout: 10000 }, async () => {
      const directory = await mkdtemp(resolve(testRoot, "reader-quota-"));
      await mkdir(directory + "/backing"); await mkdir(directory + "/mount");
      const memory = createMemoryFuseFileSystem();
      const other = kind === "native" ? await openRealFuseFileSystem(directory + "/backing") : createMemoryFuseFileSystem();
      const base = kind === "overlay-upper" ? createOverlayFuseFileSystem({ upper: memory, lower: other })
        : kind === "overlay-lower" ? createOverlayFuseFileSystem({ upper: other, lower: memory })
          : kind === "native" ? other : memory;
      const source = kind.startsWith("overlay") ? memory : base;
      for (let i = 0; i < 6; i++) await writeFuseFile(source, "/file" + i, new TextEncoder().encode("abc"));
      const quota = createQuotaFuseFileSystem(base, { maxOpenFiles: limit });
      const core = scopeFuseFileSystem(quota, () => {}, new AbortController().signal);
      let mount: Awaited<ReturnType<typeof mountFuseFileSystem>> | undefined;
      const held: Awaited<ReturnType<typeof open>>[] = [];
      try {
        for (let i = 0; i < 6; i++) assert.equal(await createNodeFsBridge(core).readFile("/file" + (distinct ? i : 0), "utf8"), "abc");
        mount = await mountFuseFileSystem(core, directory + "/mount");
        for (let i = 0; i < 6; i++) assert.equal(await readFile(directory + "/mount/file" + (distinct ? i : 0), "utf8"), "abc");
        for (let i = 0; i < limit; i++) held.push(await open(directory + "/mount/file0", "r"));
        await assert.rejects(open(directory + "/mount/file0", "r"), { code: "EMFILE" });
        await held.pop()!.close();
        held.push(await open(directory + "/mount/file0", "r"));
        assert.equal(await held.at(-1)!.readFile("utf8"), "abc");
      } finally {
        await Promise.all(held.map(file => file.close()));
        await mount?.destroy(); await core.destroy(); await quota.destroy();
        for (const fs of new Set([base, memory, other])) await fs.destroy();
        await rm(directory, { recursive: true });
      }
    });
  }
}

for (const kind of ["memory", "real", "s3"] as const) for (const wrapped of [false, true]) {
  test(`kernel ${kind} / wrapped ${wrapped}: open seekability preserves native reads and line tail`, { timeout: 10000 }, async () => {
    const { createS3FuseFileSystem } = await import("../../src/fs/s3/fuse.js");
    const { MockS3Client } = await import("../../src/fs/s3/mock.js");
    const { openRealFuseFileSystem } = await import("../../src/fs/real/fuse.js");
    const { openFuseFile } = await import("../../src/fs/fuse-runtime.js");
    const directory = await mkdtemp(resolve(testRoot, "seekability-"));
    const mountpoint = directory + "/mount", backing = directory + "/backing";
    const { mkdir } = await import("node:fs/promises");
    await mkdir(mountpoint); await mkdir(backing);
    const bytes = Buffer.from(Uint8Array.from({ length: 65537 }, (_, i) => i % 251));
    const nativeFile = directory + "/native";
    await writeFile(nativeFile, bytes);
    const client = new MockS3Client({ buckets: ["bucket"] });
    const base = kind === "s3" ? createS3FuseFileSystem({ transport: client, bucket: "bucket", maxReadBytes: 1024 * 1024 })
      : kind === "real" ? await openRealFuseFileSystem(backing) : createMemoryFuseFileSystem();
    await writeFuseFile(base, "/file", bytes);
    const quota = createQuotaFuseFileSystem(base, { maxOpenFiles: 4 });
    const core = wrapped ? scopeFuseFileSystem(quota, () => {}, new AbortController().signal) : base;
    let mount: Awaited<ReturnType<typeof mountFuseFileSystem>> | undefined;
    try {
      const handle = await openFuseFile(core, "/file", { flag: "r" });
      try { assert.equal((await core.fileInfo!(handle.ino, handle.fh)).seekable, kind !== "s3"); }
      finally { await handle.release(); }
      mount = await mountFuseFileSystem(core, mountpoint);
      const path = mountpoint + "/file";
      const python = `
import os, sys, json
fd = os.open(sys.argv[1], os.O_RDONLY)
result = {}
try:
    try: result['seek'] = os.lseek(fd, 11, os.SEEK_SET)
    except OSError as error: result['seekError'] = error.errno
    result['read'] = os.read(fd, 37).hex()
finally: os.close(fd)
print(json.dumps(result))
`;
      const seek = JSON.parse((await execute("python3", ["-c", python, path])).stdout);
      assert.deepEqual(seek, kind === "s3"
        ? { seekError: 29, read: bytes.subarray(0, 37).toString("hex") }
        : { seek: 11, read: bytes.subarray(11, 48).toString("hex") });
      assert.deepEqual((await execute("cat", [path], { encoding: "buffer" })).stdout, bytes);
      const expected = (await execute("tail", ["-n3", nativeFile], { encoding: "buffer" })).stdout;
      const pipe = execute("tail", ["-n3"], { encoding: "buffer" });
      pipe.child.stdin!.end(bytes);
      assert.deepEqual((await pipe).stdout, expected);
      assert.deepEqual((await execute("tail", ["-n3", path], { encoding: "buffer" })).stdout, expected);
      if (kind !== "s3") {
        const fd = await open(path, "r");
        try {
          const output = Buffer.alloc(37);
          assert.equal((await fd.read(output, 0, output.length, 11)).bytesRead, output.length);
          assert.deepEqual(output, bytes.subarray(11, 48));
        } finally { await fd.close(); }
      }
    } finally {
      await mount?.destroy(); await core.destroy(); await quota.destroy(); await base.destroy();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
