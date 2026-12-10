import { statFusePath, symlinkFusePath, writeFuseFile, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

type Representation = "enumerable-own" | "nonenumerable-own" | "prototype-accessor";

function reporting(representation: Representation = "prototype-accessor") {
  const fs = createMemoryFuseFileSystem();
  const reported = new Map<string, bigint>();
  const reads: string[] = [];
  function decorate(path: string, attr: FuseStat): FuseStat {
    const source = { ...attr };
    const owner = representation === "prototype-accessor" ? {} : source;
    Object.defineProperty(owner, "allocatedBytes", {
      enumerable: representation === "enumerable-own",
      get() {
        assert.equal(this, source);
        reads.push(path);
        return reported.get(path);
      },
    });
    if (owner !== source) Object.setPrototypeOf(source, owner);
    Object.defineProperty(source, "adapterState", {
      enumerable: true,
      get() { throw new Error("must not copy unrelated provider metadata"); },
    });
    Object.defineProperty(source, "blocks", { value: 91, enumerable: true });
    return source;
  }
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: decorate("/" + new TextDecoder().decode(args[1]), entry.attr) };
  };
  const getattr = fs.getattr.bind(fs);
  fs.getattr = async (...args) => {
    const attr = await getattr(...args);
    return args[0] === fs.root ? decorate("/", attr) : attr;
  };
  return { fs, reported, reads };
}

for (const representation of ["enumerable-own", "nonenumerable-own", "prototype-accessor"] as const) {
  for (const method of ["stat", "lstat"] as const) {
    for (const route of ["root", "mount"] as const) {
      test(`${method} forwards ${representation} allocation through ${route} routing`, async () => {
        const backend = reporting(representation);
        await writeFuseFile(backend.fs, "/file", new Uint8Array(7));
        const routes = [{ path: "/", core: route === "root" ? backend.fs : createMemoryFuseFileSystem(), readOnly: false }];
        if (route === "mount") routes.push({ path: "/mounted", core: backend.fs, readOnly: false });
        const filesystem = createMountFuseFileSystem(routes);
        const path = route === "root" ? "/file" : "/mounted/file";
        for (const reported of [0n, 1n, 4096n, 9007199254740993n, undefined]) {
          if (reported === undefined) backend.reported.delete("/file");
          else backend.reported.set("/file", reported);
          const before = backend.reads.filter(value => value === "/file").length;
          const result = await statFusePath(filesystem, path, { followFinal: method === "stat" });
          assert.equal(result.allocatedBytes, reported);
          assert.equal(Object.hasOwn(result, "allocatedBytes"), reported !== undefined);
          assert.equal(result.size, 7n);
          assert.equal(Object.hasOwn(result, "adapterState"), false);
          assert.equal(Object.hasOwn(result, "blocks"), false);
          assert.equal(backend.reads.filter(value => value === "/file").length, before + 1);
          if (reported !== undefined) assert.equal(Object.getOwnPropertyDescriptor(result, "allocatedBytes")?.get, undefined);
          backend.reported.set("/file", 8192n);
          assert.equal(result.allocatedBytes, reported);
        }
      });
    }
  }
}

test("synthetic mount ancestors have unknown allocation, not a mounted root's allocation", async () => {
  const backend = reporting();
  backend.reported.set("/", 4096n);
  const filesystem = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/synthetic/nested/data",core:backend.fs,readOnly:false}]);
  for (const method of ["stat", "lstat"] as const) {
    for (const path of ["/synthetic", "/synthetic/nested"]) {
      const result = await statFusePath(filesystem, path, { followFinal: method === "stat" });
      assert.equal(result.type, "directory");
      assert.equal(result.allocatedBytes, undefined);
      assert.equal(Object.hasOwn(result, "allocatedBytes"), false);
    }
    assert.equal((await statFusePath(filesystem, "/synthetic/nested/data", { followFinal: method === "stat" })).allocatedBytes, 4096n);
  }
});

test("mount stat follows allocation to the target while lstat reports the link", async () => {
  const backend = reporting();
  await writeFuseFile(backend.fs, "/file", new Uint8Array(7));
  await symlinkFusePath(backend.fs, "file", "/link");
  backend.reported.set("/file", 4096n);
  backend.reported.set("/link", 0n);
  const filesystem = createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:createReadOnlyFuseFileSystem(backend.fs),readOnly:false}]));
  const followed = await statFusePath(filesystem, "/data/link");
  const link = await statFusePath(filesystem, "/data/link", {followFinal:false});
  assert.equal(followed.type, "file");
  assert.equal(followed.allocatedBytes, 4096n);
  assert.equal(link.type, "symlink");
  assert.equal(link.allocatedBytes, 0n);
});

test("mounted memory files do not acquire allocation from logical size", async () => {
  const backend = createMemoryFuseFileSystem();
  await writeFuseFile(backend, "/file", new Uint8Array(8192));
  const filesystem = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:backend,readOnly:false}]);
  for (const method of ["stat", "lstat"] as const) {
    const result = await statFusePath(filesystem, "/data/file", { followFinal: method === "stat" });
    assert.equal(result.size, 8192n);
    assert.equal(result.allocatedBytes, undefined);
    assert.equal(Object.hasOwn(result, "allocatedBytes"), false);
  }
});
