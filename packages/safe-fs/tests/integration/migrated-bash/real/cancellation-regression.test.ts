import { createNodeFsBridge } from "../../../../src/node/filesystem.js";
import { linkFusePath, mkdirFusePath, readFuseFile, readFuseFileStream, removeFusePath, renameFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "../../../../src/runtime-core.js";
import assert from "node:assert/strict";
import * as native from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { FsOptions } from "../../../../src/contracts/filesystem.js";
import type { FuseFileSystem } from "../../../../src/runtime-core.js";
import { bytes, errno, fixture, text } from "./helpers.js";

async function snapshot(root: string): Promise<unknown[]> {
  const entries = await native.readdir(root);
  return Promise.all(entries.sort().map(async (name) => {
    const path = join(root, name);
    const stats = await native.lstat(path);
    return {
      name, mode: stats.mode, mtimeMs: stats.mtimeMs, ino: stats.ino, nlink: stats.nlink,
      data: stats.isFile() ? await native.readFile(path, "utf8") : undefined,
      target: stats.isSymbolicLink() ? await native.readlink(path) : undefined,
      entries: stats.isDirectory() ? await snapshot(path) : undefined,
    };
  }));
}

const mutations: {
  name: string;
  method: keyof FuseFileSystem;
  run(filesystem: FuseFileSystem, options: FsOptions): Promise<unknown>;
}[] = [
  { name: "rm", method: "unlink", run: (filesystem, options) => removeFusePath(filesystem, "/victim", options) },
  { name: "rename source", method: "lookup", run: (filesystem, options) => renameFusePath(filesystem, "/source", "/victim", options) },
  { name: "rename destination", method: "lookup", run: (filesystem, options) => renameFusePath(filesystem, "/source", "/victim", options) },
  { name: "copyFile source", method: "lookup", run: (filesystem, options) => createNodeFsBridge(filesystem, options).copyFile("/source", "/victim") },
  { name: "copyFile destination", method: "lookup", run: (filesystem, options) => createNodeFsBridge(filesystem, options).copyFile("/source", "/victim") },
  { name: "mkdir", method: "mkdir", run: (filesystem, options) => mkdirFusePath(filesystem, "/created", options) },
  { name: "symlink", method: "symlink", run: (filesystem, options) => symlinkFusePath(filesystem, "/source", "/created", options) },
  { name: "link", method: "link", run: (filesystem, options) => linkFusePath(filesystem, "/source", "/created", options) },
  { name: "chmod", method: "setattr", run: (filesystem, options) => setattrFusePath(filesystem, "/victim", { mode: 0o400 }, options) },
  { name: "utimes", method: "setattr", run: (filesystem, options) => setattrFusePath(filesystem, "/victim", { atimeNs: 1_000_000_000n, mtimeNs: 2_000_000_000n }, options) },
  { name: "truncate", method: "setattr", run: (filesystem, options) => setattrFusePath(filesystem, "/victim", { size: 0n }, options) },
  { name: "writeFile", method: "open", run: (filesystem, options) => writeFuseFile(filesystem, "/victim", bytes("replace"), options) },
  { name: "appendFile", method: "open", run: (filesystem, options) => writeFuseFile(filesystem, "/victim", bytes("append"), { ...options, flag: "a" }) },
];

for (const mutation of mutations) {
  test(`cancellation after ${mutation.name} resolution does not start a mutation`, async (context) => {
    const { filesystem, root } = await fixture(context);
    await writeFuseFile(filesystem, "/victim", bytes("keep"));
    await writeFuseFile(filesystem, "/source", bytes("source"));
    const before = await snapshot(root);
    const controller = new AbortController();
    const reason = new Error(`cancel ${mutation.name}`);
    const original = filesystem[mutation.method];
    assert.equal(typeof original, "function");
    let calls = 0;
    Reflect.set(filesystem, mutation.method, async (...args: unknown[]) => {
      const destination = mutation.name.endsWith("destination");
      if (mutation.method !== "lookup" || Buffer.from(args[1] as Uint8Array).toString() === (destination ? "victim" : "source")) {
        calls++;
        controller.abort(reason);
      }
      return Reflect.apply(original as (...args: unknown[]) => unknown, filesystem, args);
    });
    await assert.rejects(mutation.run(filesystem, { signal: controller.signal }), mutation.name.startsWith("copyFile")
      ? { name: "AbortError", code: "ABORT_ERR" }
      : (error: unknown) => error === reason);
    assert.equal(calls, 1);
    assert.deepEqual(await snapshot(root), before);
  });
}

for (const operation of ["rm", "rename"] as const) {
  const boundary = operation === "rm" ? "root verification" : "destination lookup";
  test(`${operation} checks cancellation after final ${boundary}`, async (context) => {
    const { filesystem, root } = await fixture(context);
    await writeFuseFile(filesystem, "/victim", bytes("keep"));
    await writeFuseFile(filesystem, "/source", bytes("source"));
    const before = await snapshot(root);
    const controller = new AbortController();
    const reason = new Error(`cancel final ${boundary}`);
    if (operation === "rm") {
      const getattr = filesystem.getattr;
      filesystem.getattr = async (...args) => {
        const result = await getattr(...args);
        if (args[0] === filesystem.root) controller.abort(reason);
        return result;
      };
    } else {
      const lookup = filesystem.lookup;
      filesystem.lookup = async (...args) => {
        const result = await lookup(...args);
        if (Buffer.from(args[1]).toString() === "victim") controller.abort(reason);
        return result;
      };
    }
    const options = { signal: controller.signal };
    const pending = operation === "rm"
      ? removeFusePath(filesystem, "/victim", options)
      : renameFusePath(filesystem, "/source", "/victim", options);
    await assert.rejects(pending, (error) => error === reason);
    assert.deepEqual(await snapshot(root), before);
  });
}

test("recursive mkdir checks cancellation after root resolution before creating parents", async (context) => {
  const { filesystem, root } = await fixture(context);
  const controller = new AbortController();
  const reason = new Error("cancel traversal");
  const getattr = filesystem.getattr;
  filesystem.getattr = async (...args) => {
    const result = await getattr(...args);
    controller.abort(reason);
    return result;
  };
  await assert.rejects(mkdirFusePath(filesystem, "/created/child", {
    recursive: true, signal: controller.signal,
  }), (error) => error === reason);
  assert.deepEqual(await native.readdir(root), []);
});

test("symlink checks cancellation at native creation admission", async (context) => {
  const { filesystem, root } = await fixture(context);
  const controller = new AbortController();
  const reason = new Error("cancel target traversal");
  const symlink = filesystem.symlink!;
  filesystem.symlink = async (...args) => {
    controller.abort(reason);
    return symlink(...args);
  };
  await assert.rejects(symlinkFusePath(filesystem, "missing", "/created", {
    signal: controller.signal,
  }), (error) => error === reason);
  assert.deepEqual(await native.readdir(root), []);
});

test("cancellation keeps completed stream writes without promising rollback", async (context) => {
  const { filesystem } = await fixture(context);
  const controller = new AbortController();
  const reason = new Error("cancel after first chunk");
  async function* source() {
    yield bytes("completed");
    controller.abort(reason);
    yield bytes("not written");
  }
  await assert.rejects(writeFuseFile(filesystem, "/partial", source(), {
    signal: controller.signal,
  }), (error) => error === reason);
  assert.equal(text(await readFuseFile(filesystem, "/partial")), "completed");
});

async function streamFixture(context: TestContext, configure: (filesystem: FuseFileSystem) => void,
  afterClose: () => Promise<void> = async () => {}) {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "/input", bytes("data"));
  const backing = { ...filesystem };
  const handles: { ino: Parameters<typeof backing.open>[0]; fh: Awaited<ReturnType<typeof backing.open>> }[] = [];
  const calls = { close: 0 };
  filesystem.open = async (...args) => {
    const fh = await backing.open(...args);
    handles.push({ ino: args[0], fh });
    return fh;
  };
  configure(filesystem);
  filesystem.release = async (...args) => {
    calls.close++;
    await backing.release(...args);
    await afterClose();
  };
  return { filesystem, backing, handles, calls };
}

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(accept => { resolve = accept; });
  return { promise, resolve };
}

for (const reason of [Object.assign(new Error("read failure"), { code: "EIO" }), undefined, null, false, 0, ""]) {
  test(`readStream preserves read failure ${String(reason)} over close failure`, async (context) => {
    const { filesystem, backing, handles, calls } = await streamFixture(context, handle => {
      context.mock.method(handle, "read", async () => { throw reason; });
    }, async () => { throw Object.assign(new Error("close failure"), { code: "EBADF" }); });
    await assert.rejects(readFuseFileStream(filesystem, "/input")[Symbol.asyncIterator]().next(), error => Object.is(error, reason));
    assert.equal(calls.close, 1);
    assert.equal(handles.length, 1);
    await assert.rejects(backing.read(handles[0]!.ino, handles[0]!.fh, 0n, 1), errno("EBADF"));
  });
}

for (const reason of [new Error("read cancelled"), null, false, 0, ""]) {
  test(`readStream preserves cancellation ${String(reason)} over close failure`, async (context) => {
    const controller = new AbortController();
    const { filesystem, backing, handles, calls } = await streamFixture(context, handle => {
      context.mock.method(handle, "read", async () => {
        controller.abort(reason);
        throw reason;
      });
    }, async () => { throw Object.assign(new Error("close failure"), { code: "EBADF" }); });
    await assert.rejects(readFuseFileStream(filesystem, "/input", { signal: controller.signal })[Symbol.asyncIterator]().next(),
      error => Object.is(error, reason));
    assert.equal(calls.close, 1);
    await assert.rejects(backing.read(handles[0]!.ino, handles[0]!.fh, 0n, 1), errno("EBADF"));
  });
}

for (const completion of ["EOF", "return"] as const) {
  for (const closeFails of [false, true]) {
    test(`readStream awaits ${completion} close with failure=${closeFails}`, async (context) => {
      const started = gate(), release = gate();
      context.after(() => { release.resolve(); });
      const { filesystem, backing, handles, calls } = await streamFixture(context, () => {}, async () => {
        started.resolve();
        await release.promise;
        if (closeFails) throw Object.assign(new Error("close failure"), { code: "EBADF" });
      });
      const iterator = readFuseFileStream(filesystem, "/input")[Symbol.asyncIterator]();
      assert.deepEqual(await iterator.next(), { done: false, value: bytes("data") });
      let settled = false;
      const pending = (completion === "EOF" ? iterator.next() : iterator.return!(undefined)).finally(() => { settled = true; });
      const checked = closeFails ? assert.rejects(pending, (error: unknown) => (error as { code?: string }).code === "EBADF") : pending;
      try {
        await started.promise;
        assert.equal(settled, false);
        assert.equal(calls.close, 1);
        await assert.rejects(backing.read(handles[0]!.ino, handles[0]!.fh, 0n, 1), errno("EBADF"));
      } finally { release.resolve(); }
      await checked;
      assert.equal(settled, true);
      assert.deepEqual(await iterator.next(), { done: true, value: undefined });
      assert.equal(calls.close, 1);
    });
  }
}

for (const cancelled of [false, true]) {
  test(`readStream awaits close before publishing ${cancelled ? "cancellation" : "read failure"}`, async (context) => {
    const controller = new AbortController(), reason = new Error("cancel read");
    const readFailure = Object.assign(new Error("read failure"), { code: "EIO" });
    const started = gate(), release = gate();
    context.after(() => { release.resolve(); });
    const { filesystem, calls } = await streamFixture(context, handle => {
      context.mock.method(handle, "read", async () => {
        if (cancelled) { controller.abort(reason); throw reason; }
        throw readFailure;
      });
    }, async () => { started.resolve(); await release.promise; });
    let settled = false;
    const pending = readFuseFileStream(filesystem, "/input", { signal: controller.signal })[Symbol.asyncIterator]().next()
      .finally(() => { settled = true; });
    const checked = assert.rejects(pending, error => error === (cancelled ? reason : readFailure));
    try { await started.promise; assert.equal(settled, false); }
    finally { release.resolve(); }
    await checked;
    assert.equal(calls.close, 1);
  });
}
