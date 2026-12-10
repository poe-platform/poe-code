import { statFusePath, symlinkFusePath, type FuseStat, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { createFixture, metadata } from "./fixture.js";

for (const method of ["getattr", "lookup"] as const) {
  for (const representation of ["enumerable-own", "nonenumerable-own", "prototype-accessor"] as const) {
    for (const reported of [undefined, 0n, 1n, 4096n, BigInt(Number.MAX_SAFE_INTEGER)]) {
      test(`${method} forwards reported allocation ${reported} from ${representation}`, async () => {
        const fixture = await createFixture();
        const source = { ...fixture.state.attr };
        let current = reported;
        let reads = 0;
        const owner = representation === "prototype-accessor" ? {} : source;
        Object.defineProperty(owner, "allocatedBytes", {
          enumerable: representation === "enumerable-own",
          get() {
            assert.equal(this, source);
            reads++;
            return current;
          },
        });
        if (owner !== source) Object.setPrototypeOf(source, owner);
        Object.defineProperty(source, "adapterState", {
          enumerable: true,
          get() { throw new Error("must not copy unrelated provider metadata"); },
        });
        Object.defineProperty(source, "blocks", { value: 91, enumerable: true });
        fixture.state.attr = source;
        const filesystem = createReadOnlyFuseFileSystem(fixture.filesystem);
        const options = { signal: new AbortController().signal };
        const result = await metadata(filesystem, method, options);
        assert.equal(result.allocatedBytes, reported);
        assert.equal(Object.hasOwn(result, "allocatedBytes"), reported !== undefined);
        assert.equal(result.size, 4n);
        assert.equal(result.type, source.type);
        assert.equal(Object.hasOwn(result, "adapterState"), false);
        assert.equal(Object.hasOwn(result, "blocks"), false);
        assert.equal(reads, 1);
        assert.deepEqual(fixture.calls, [method]);
        if (reported !== undefined) {
          assert.deepEqual(Object.getOwnPropertyDescriptor(result, "allocatedBytes"), {
            value: reported, writable: true, enumerable: true, configurable: true,
          });
        }
        current = 8192n;
        assert.equal(result.allocatedBytes, reported);
        assert.equal((await metadata(filesystem, method)).allocatedBytes, 8192n);
      });
    }
  }

  test(`${method} propagates allocation accessor failures`, async () => {
    const fixture = await createFixture();
    const failure = new Error("allocation metadata unavailable");
    Object.defineProperty(fixture.state.attr, "allocatedBytes", { get() { throw failure; } });
    await assert.rejects(metadata(createReadOnlyFuseFileSystem(fixture.filesystem), method), error => error === failure);
  });

  test(`${method} forwards a provider-reported directory allocation`, async () => {
    const fixture = await createFixture();
    const directory: FuseStat = { ...fixture.state.attr, type: "directory", size: 0n, allocatedBytes: 4096n };
    fixture.state.attr = directory;
    const result = await metadata(createReadOnlyFuseFileSystem(fixture.filesystem), method);
    assert.equal(result.type, "directory");
    assert.equal(result.allocatedBytes, directory.allocatedBytes);
  });
}

test("read-only memory views leave allocation unknown, including nonempty files", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new Uint8Array(8192));
  await symlinkFusePath(memory, "/file", "/link");
  const filesystem = createReadOnlyFuseFileSystem(memory);
  for (const path of ["/", "/file", "/link"]) {
    for (const followFinal of [true, false]) {
      const result = await statFusePath(filesystem, path, { followFinal });
      assert.equal(result.allocatedBytes, undefined);
      assert.equal(Object.hasOwn(result, "allocatedBytes"), false);
    }
  }
});
