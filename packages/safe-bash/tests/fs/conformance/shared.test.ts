import { createNodeFsBridge } from "@poe-code/safe-fs";
import { accessFusePath, linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, realpathFusePath, removeFusePath, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { collectBytes } from "../../../src/contracts/io.js";
import { adapters, binary, cancellation, errno, sourceState } from "./fixtures.js";

const initialState = await sourceState();
test("independent conformance source provenance", async (context) => {
  context.diagnostic(JSON.stringify({ sourceSha256: initialState }));
  context.after(async () => assert.deepEqual(await sourceState(), initialState, "sources changed during provenance check"));
});

type Check = (fs: FuseFileSystem, context: TestContext) => Promise<void>;
const checks: Record<string, Check> = {
  "binary round trip preserves NUL, high bytes, and detached read copies": async (fs) => {
    const input = new Uint8Array(binary);
    await writeFuseFile(fs, "/bytes", input);
    input.fill(42);
    const read = await readFuseFile(fs, "/bytes");
    assert.deepEqual(read, binary);
    read.fill(43);
    assert.deepEqual(await readFuseFile(fs, "/bytes"), binary);
    assert.equal((await statFusePath(fs, "/bytes")).size, BigInt(binary.length));
  },
  "write handles sliced typed arrays without leaking backing bytes": async (fs) => {
    await writeFuseFile(fs, "/slice", binary.subarray(251, 267));
    assert.deepEqual(await readFuseFile(fs, "/slice"), binary.slice(251, 267));
  },
  "overwrite truncates and zero-byte reads honor maxBytes zero": async (fs) => {
    await writeFuseFile(fs, "/bytes", binary);
    await writeFuseFile(fs, "/bytes", new Uint8Array());
    assert.deepEqual(await readFuseFile(fs, "/bytes", { maxBytes: 0 }), new Uint8Array());
    assert.equal((await statFusePath(fs, "/bytes")).size, 0n);
  },
  "read maxBytes rejects overflow and accepts exact size": async (fs) => {
    await writeFuseFile(fs, "/bytes", binary);
    await assert.rejects(readFuseFile(fs, "/bytes", { maxBytes: binary.length - 1 }), errno("EFBIG"));
    assert.deepEqual(await readFuseFile(fs, "/bytes", { maxBytes: binary.length }), binary);
  },
  "append writes creates and appends exact bytes": async (fs) => {
    await writeFuseFile(fs, "/append", binary.subarray(0, 513), { flag: "a" });
    await writeFuseFile(fs, "/append", binary.subarray(513), { flag: "a" });
    assert.deepEqual(await readFuseFile(fs, "/append"), binary);
  },
  "write flag a appends existing bytes": async (fs) => {
    await writeFuseFile(fs, "/append", binary.subarray(0, 513));
    await writeFuseFile(fs, "/append", binary.subarray(513), { flag: "a" });
    assert.deepEqual(await readFuseFile(fs, "/append"), binary);
  },
  "exclusive wx rejects existing files without modifying content": async (fs) => {
    await writeFuseFile(fs, "/exclusive", binary, { flag: "wx" });
    await assert.rejects(writeFuseFile(fs, "/exclusive", new Uint8Array([9]), { flag: "wx" }), errno("EEXIST"));
    assert.deepEqual(await readFuseFile(fs, "/exclusive"), binary);
  },
  "exclusive ax creates once without modifying existing content": async (fs) => {
    await writeFuseFile(fs, "/exclusive", binary, { flag: "ax" });
    await assert.rejects(writeFuseFile(fs, "/exclusive", new Uint8Array([9]), { flag: "ax" }), errno("EEXIST"));
    assert.deepEqual(await readFuseFile(fs, "/exclusive"), binary);
  },
  "missing read/stat/lstat/access/realpath preserve ENOENT": async (fs) => {
    for (const operation of [() => readFuseFile(fs, "/missing"), () => statFusePath(fs, "/missing"), () => statFusePath(fs, "/missing", { followFinal: false }),
      () => accessFusePath(fs, "/missing"), () => realpathFusePath(fs, "/missing")]) await assert.rejects(operation(), errno("ENOENT"));
  },
  "missing parents do not get created by writeFile": async (fs) => {
    await assert.rejects(writeFuseFile(fs, "/missing/child", binary), errno("ENOENT"));
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  },
  "write through non-directory parent produces ENOTDIR and preserves bytes": async (fs) => {
    await writeFuseFile(fs, "/file", binary);
    await assert.rejects(writeFuseFile(fs, "/file/child", binary), errno("ENOTDIR"));
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
  },
  "read through non-directory parent produces ENOTDIR and preserves bytes": async (fs) => {
    await writeFuseFile(fs, "/file", binary);
    await assert.rejects(readFuseFile(fs, "/file/child"), errno("ENOTDIR"));
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
  },
  "readdir on a file produces ENOTDIR and preserves bytes": async (fs) => {
    await writeFuseFile(fs, "/file", binary);
    await assert.rejects(readFuseDirectory(fs, "/file"), errno("ENOTDIR"));
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
  },
  "reading and overwriting directories produce EISDIR": async (fs) => {
    await mkdirFusePath(fs, "/dir");
    await assert.rejects(readFuseFile(fs, "/dir"), errno("EISDIR"));
    await assert.rejects(writeFuseFile(fs, "/dir", binary), errno("EISDIR"));
    assert.equal((await statFusePath(fs, "/dir")).type, "directory");
  },
  "trailing slash requires a directory, not lexical stripping": async (fs) => {
    await writeFuseFile(fs, "/file", binary);
    await assert.rejects(readFuseFile(fs, "/file/"), errno("ENOTDIR"));
    await assert.rejects(statFusePath(fs, "/file/"), errno("ENOTDIR"));
  },
  "recursive mkdir creates exactly one tree and is idempotent": async (fs) => {
    await mkdirFusePath(fs, "/tree/child/leaf", { recursive: true });
    await mkdirFusePath(fs, "/tree/child/leaf", { recursive: true });
    assert.deepEqual((await readFuseDirectory(fs, "/tree")).map(entry => ({ name: Buffer.from(entry.name).toString(), type: entry.type })), [{ name: "child", type: "directory" }]);
    await assert.rejects(mkdirFusePath(fs, "/tree"), errno("EEXIST"));
    await assert.rejects(mkdirFusePath(fs, "/missing/child"), errno("ENOENT"));
  },
  "nonrecursive directory removal fails closed on nonempty directories": async (fs, context) => {
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/file", binary);
    await assert.rejects(removeFusePath(fs, "/dir"), (error: unknown) => {
      errno("EISDIR", "ENOTEMPTY", "ENOTSUP")(error);
      context.diagnostic(`DIRECTORY POLICY: ${String(error)}`);
      return true;
    });
    assert.deepEqual(await readFuseFile(fs, "/dir/file"), binary);
  },
  "recursive directory removal removes an empty directory": async (fs) => {
    await mkdirFusePath(fs, "/empty");
    await removeFusePath(fs, "/empty", { recursive: true });
    await assert.rejects(statFusePath(fs, "/empty"), errno("ENOENT"));
  },
  "recursive rm preserves sibling-prefix names": async (fs) => {
    await mkdirFusePath(fs, "/dir/sub", { recursive: true });
    await writeFuseFile(fs, "/dir/sub/file", binary);
    await writeFuseFile(fs, "/directory", binary);
    await removeFusePath(fs, "/dir", { recursive: true });
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => ({ name: Buffer.from(entry.name).toString(), type: entry.type })), [{ name: "directory", type: "file" }]);
  },
  "force only suppresses absent paths": async (fs) => {
    await removeFusePath(fs, "/missing", { force: true });
    await assert.rejects(removeFusePath(fs, "/missing"), errno("ENOENT"));
    await assert.rejects(removeFusePath(fs, "/bad\0path", { force: true }), errno("EINVAL"));
  },
  "file rename replaces destination and removes source": async (fs) => {
    await writeFuseFile(fs, "/source", binary);
    await writeFuseFile(fs, "/dest", new Uint8Array([8]));
    await renameFusePath(fs, "/source", "/dest");
    assert.deepEqual(await readFuseFile(fs, "/dest"), binary);
    await assert.rejects(statFusePath(fs, "/source"), errno("ENOENT"));
  },
  "directory rename moves all descendants and preserves siblings": async (fs) => {
    await mkdirFusePath(fs, "/tree/sub", { recursive: true });
    await writeFuseFile(fs, "/tree/sub/file", binary);
    await writeFuseFile(fs, "/tree-sibling", binary);
    await renameFusePath(fs, "/tree", "/moved");
    assert.deepEqual(await readFuseFile(fs, "/moved/sub/file"), binary);
    assert.deepEqual(await readFuseFile(fs, "/tree-sibling"), binary);
    await assert.rejects(statFusePath(fs, "/tree"), errno("ENOENT"));
  },
  "rename onto self is a no-op; missing source still fails": async (fs) => {
    await writeFuseFile(fs, "/file", binary);
    await renameFusePath(fs, "/file", "/file");
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
    await assert.rejects(renameFusePath(fs, "/missing", "/missing"), errno("ENOENT"));
  },
  "rename cannot move a directory beneath itself": async (fs) => {
    await mkdirFusePath(fs, "/tree/sub", { recursive: true });
    await assert.rejects(renameFusePath(fs, "/tree", "/tree/sub/moved"), errno("EINVAL"));
    assert.equal((await statFusePath(fs, "/tree/sub")).type, "directory");
  },
  "rename file onto directory has EISDIR and preserves both": async (fs) => {
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/file", binary);
    await assert.rejects(renameFusePath(fs, "/file", "/dir"), errno("EISDIR"));
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
    assert.equal((await statFusePath(fs, "/dir")).type, "directory");
  },
  "rename onto empty directory replaces it": async (fs) => {
    await mkdirFusePath(fs, "/source");
    await writeFuseFile(fs, "/source/file", binary);
    await mkdirFusePath(fs, "/dest");
    await renameFusePath(fs, "/source", "/dest");
    assert.deepEqual(await readFuseFile(fs, "/dest/file"), binary);
    await assert.rejects(statFusePath(fs, "/source"), errno("ENOENT"));
  },
  "copyFile duplicates bytes, exclusive copy preserves destination": async (fs) => {
    await writeFuseFile(fs, "/source", binary);
    await createNodeFsBridge(fs).copyFile("/source", "/copy");
    await writeFuseFile(fs, "/source", new Uint8Array([17]));
    await assert.rejects(createNodeFsBridge(fs).copyFile("/source", "/copy", 1), errno("EEXIST"));
    assert.deepEqual(await readFuseFile(fs, "/copy"), binary);
  },
  "copyFile replaces an existing destination by default": async (fs) => {
    await writeFuseFile(fs, "/source", binary);
    await writeFuseFile(fs, "/copy", new Uint8Array([9]));
    await createNodeFsBridge(fs).copyFile("/source", "/copy");
    assert.deepEqual(await readFuseFile(fs, "/copy"), binary);
    assert.deepEqual(await readFuseFile(fs, "/source"), binary);
  },
  "copyFile refuses a directory source": async (fs) => {
    await mkdirFusePath(fs, "/dir");
    await assert.rejects(createNodeFsBridge(fs).copyFile("/dir", "/copy"), errno("EISDIR", "ENOTSUP"));
    await assert.rejects(statFusePath(fs, "/copy"), errno("ENOENT"));
  },
  "Unicode and literal URL metacharacters round-trip": async (fs) => {
    for (const name of ["雪☃", "%2e%2e", "a%2fb", "hash#query?", "space & quote'\""]) {
      await writeFuseFile(fs, `/${name}`, binary);
      assert.deepEqual(await readFuseFile(fs, `/${name}`), binary);
    }
    assert.equal((await readFuseDirectory(fs, "/")).length, 5);
  },
  "NUL and non-string paths reject EINVAL without mutation": async (fs) => {
    for (const path of ["/bad\0name", null, 42, {}]) {
      await assert.rejects(writeFuseFile(fs, path as string, binary), errno("EINVAL"));
    }
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  },
  "malformed read limits reject EINVAL": async (fs) => {
    await writeFuseFile(fs, "/file", binary);
    for (const maxBytes of [-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(readFuseFile(fs, "/file", { maxBytes }), errno("EINVAL"));
    }
  },
  "malformed payload and flag reject EINVAL without data loss": async (fs) => {
    await writeFuseFile(fs, "/file", binary);
    await assert.rejects(writeFuseFile(fs, "/file", "text" as unknown as Uint8Array), (error: unknown) => error instanceof TypeError || errno("EINVAL")(error));
    await assert.rejects(writeFuseFile(fs, "/file", new Uint8Array(), { flag: "invalid" as "w" }), errno("EINVAL"));
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
  },
  "stat metadata is finite and type-consistent": async (fs) => {
    await writeFuseFile(fs, "/file", binary);
    const stat = await statFusePath(fs, "/file");
    assert.equal(stat.type, "file");
    assert.equal(stat.size, BigInt(binary.length));
    assert.ok(Number.isFinite(stat.mode));
    for (const value of [stat.atimeNs, stat.mtimeNs, stat.ctimeNs]) assert.equal(typeof value, "bigint");
    assert.equal((await statFusePath(fs, "/file", { followFinal: false })).type, "file");
    assert.equal(await realpathFusePath(fs, "./file"), "/file");
  },
  "large directory lists every child exactly once": async (fs) => {
    await mkdirFusePath(fs, "/listing");
    const names = Array.from({ length: 137 }, (_, index) => `file-${String(index).padStart(4, "0")}`);
    for (const name of names) await writeFuseFile(fs, `/listing/${name}`, new Uint8Array([0, 128, 255]));
    await mkdirFusePath(fs, "/listing/child");
    await writeFuseFile(fs, "/listing/child/hidden", binary);
    const entries = await readFuseDirectory(fs, "/listing");
    assert.deepEqual(entries.map((entry) => Buffer.from(entry.name).toString()).sort(), [...names, "child"].sort());
    assert.equal(entries.filter((entry) => entry.type === "directory").length, 1);
    assert.equal(entries.filter((entry) => entry.type === "file").length, names.length);
  },
};

for (const adapter of adapters) {
  test(`${adapter.name}: explicit Infinity permits unlimited reads`, async (context) => {
    const { fs } = await adapter.create(context);
    await writeFuseFile(fs, "/file", binary);
    assert.deepEqual(await readFuseFile(fs, "/file", { maxBytes: Infinity }), binary);
  });
  for (const [name, check] of Object.entries(checks)) {
    test(`${adapter.name}: shared ${name}`, { timeout: 20000 }, async (context) => {
      const { fs } = await adapter.create(context);
      await check(fs, context);
    });
  }
  for (const method of ["readFile", "stat", "lstat", "readdir", "realpath", "access", "writeFile", "mkdir", "rm", "rename", "copyFile"] as const) {
    test(`${adapter.name}: pre-aborted ${method} rejects cancellation without mutation`, async (context) => {
      const { fs } = await adapter.create(context);
      await mkdirFusePath(fs, "/dir");
      await writeFuseFile(fs, "/file", binary);
      const signal = AbortSignal.abort(new Error("independent cancellation"));
      const operations = {
        readFile: () => readFuseFile(fs, "/file", { signal }), stat: () => statFusePath(fs, "/file", { signal }),
        lstat: () => statFusePath(fs, "/file", { signal, followFinal: false }), readdir: () => readFuseDirectory(fs, "/dir", { signal }),
        realpath: () => realpathFusePath(fs, "/file", { signal }), access: () => accessFusePath(fs, "/file", 0, { signal }),
        writeFile: () => writeFuseFile(fs, "/file", new Uint8Array(), { signal }), mkdir: () => mkdirFusePath(fs, "/new", { signal }),
        rm: () => removeFusePath(fs, "/file", { signal }), rename: () => renameFusePath(fs, "/file", "/renamed", { signal }),
        copyFile: () => createNodeFsBridge(fs, { signal }).copyFile("/file", "/copied"),
      };
      await assert.rejects(operations[method](), method === "copyFile"
        ? { name: "AbortError", code: "ABORT_ERR" }
        : cancellation(signal));
      assert.deepEqual(await readFuseFile(fs, "/file"), binary);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map((entry) => Buffer.from(entry.name).toString()).sort(), ["dir", "file"]);
    });
  }
  test(`${adapter.name}: symlinks follow native method support, dangling links and cycles stay explicit`, async (context) => {
    const { fs } = await adapter.create(context);
    if (!fs.symlink) {
      await assert.rejects(symlinkFusePath(fs, "/target", "/link"), errno("ENOTSUP"));
      await assert.rejects(readlinkFusePath(fs, "/link"), errno("ENOENT", "ENOTSUP"));
      assert.deepEqual(await readFuseDirectory(fs, "/"), []);
      context.diagnostic("NATIVE METHOD GAP: symlink absent; mutation rejects ENOTSUP");
      return;
    }
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/file", binary);
    await symlinkFusePath(fs, "dir/file", "/link");
    assert.equal(await readlinkFusePath(fs, "/link"), "dir/file");
    assert.equal((await statFusePath(fs, "/link", { followFinal: false })).type, "symlink");
    assert.equal((await statFusePath(fs, "/link")).type, "file");
    assert.deepEqual(await readFuseFile(fs, "/link"), binary);
    assert.equal(await realpathFusePath(fs, "/link"), "/dir/file");
    await symlinkFusePath(fs, "/missing", "/dangling");
    assert.equal((await statFusePath(fs, "/dangling", { followFinal: false })).type, "symlink");
    await assert.rejects(statFusePath(fs, "/dangling"), errno("ENOENT"));
    await symlinkFusePath(fs, "/loop-b", "/loop-a");
    await symlinkFusePath(fs, "/loop-a", "/loop-b");
    await assert.rejects(readFuseFile(fs, "/loop-a"), errno("ELOOP"));
    await removeFusePath(fs, "/link");
    assert.deepEqual(await readFuseFile(fs, "/dir/file"), binary);
  });
  test(`${adapter.name}: hardlink methods match inode-sharing or fail-closed behavior`, async (context) => {
    const { fs } = await adapter.create(context);
    await writeFuseFile(fs, "/file", binary);
    if (!fs.link) {
      await assert.rejects(linkFusePath(fs, "/file", "/alias"), errno("ENOTSUP"));
      await assert.rejects(statFusePath(fs, "/alias"), errno("ENOENT"));
      assert.deepEqual(await readFuseFile(fs, "/file"), binary);
      context.diagnostic("NATIVE METHOD GAP: link absent; mutation rejects ENOTSUP");
      return;
    }
    assert.ok(fs.link);
    await linkFusePath(fs, "/file", "/alias");
    await writeFuseFile(fs, "/alias", new Uint8Array([255, 0]));
    assert.deepEqual(await readFuseFile(fs, "/file"), new Uint8Array([255, 0]));
    assert.equal((await statFusePath(fs, "/file")).ino, (await statFusePath(fs, "/alias")).ino);
  });
  test(`${adapter.name}: streaming reads preserve byte ranges and chunk bounds`, async (context) => {
    const { fs } = await adapter.create(context);
    await writeFuseFile(fs, "/file", binary);
    assert.deepEqual(await collectBytes(readFuseFileStream(fs, "/file", { start: 253, endExclusive: 1027, chunkSize: 17 }), { maxBytes: 774 }), binary.slice(253, 1027));
  });
  test(`${adapter.name}: streaming writes preserve exact bytes`, async (context) => {
    const { fs } = await adapter.create(context);
    await writeFuseFile(fs, "/file", binary);
    const source = (async function* () { yield binary.subarray(0, 253); yield binary.subarray(253); })();
    await writeFuseFile(fs, "/streamed", source);
    assert.deepEqual(await readFuseFile(fs, "/streamed"), binary);
    await writeFuseFile(fs, "/streamed", (async function* () { yield binary.subarray(0, 3); })());
    assert.deepEqual(await readFuseFile(fs, "/streamed"), binary.slice(0, 3));
  });
}

test("conformance source state remained stable during suite", async () => {
  assert.deepEqual(await sourceState(), initialState, "source owner edited files during this run; rerun for stable evidence");
});
