import assert from "node:assert/strict";
import test from "node:test";
import {
  createMountFuseFileSystem, readFuseDirectory, readFuseFile,
  registerFuseIdentity, resolveFuseIdentity, writeFuseFile, type FuseFileSystem,
} from "@poe-code/safe-fs/runtime-core";
import { createReadOnlyFuseFileSystem } from "../../../../../src/fs/readonly/index.js";
import { FsError } from "../../../../../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../../../../../src/fs/memory/index.js";
import { MockS3Client, createS3FuseFileSystem } from "../../../../../src/fs/s3/index.js";
import { MockDav } from "../../../webdav/mock.js";
import { bytes, comparison, opaque, runCopy } from "./support.js";

const sourceBytes = bytes("source bytes"), targetBytes = bytes("independent target survives");

function adapter(kind: "memory" | "s3", store: MockS3Client, prefix: string) {
  return kind === "memory" ? createMemoryFuseFileSystem()
    : createS3FuseFileSystem({ bucket: "bucket", prefix, transport: store });
}

function mounted(source: FuseFileSystem, target: FuseFileSystem) {
  return createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/left", core: source, readOnly: false },
    { path: "/right", core: target, readOnly: false },
    { path: "/alias", core: createReadOnlyFuseFileSystem(target), readOnly: false },
  ]);
}

for (const kind of ["memory", "s3"] as const) {
  for (const inherited of [false, true]) for (const late of [false, true]) {
    for (const size of [13, 65537]) {
      test(`${kind} faithful writer: inherited=${inherited}, late=${late}, bytes=${size}`, async () => {
        const store = new MockS3Client({ buckets: ["bucket"] });
        const source = adapter(kind, store, "left"), target = adapter(kind, store, "right");
        const payload = Uint8Array.from({ length: size }, (_, index) => index % 256);
        await writeFuseFile(source, "/source", payload);
        await writeFuseFile(source, "/keep", sourceBytes);
        await writeFuseFile(target, "/target", targetBytes);
        let writes = 0;
        const write = target.write!.bind(target);
        const forwarded: NonNullable<FuseFileSystem["write"]> = (...args) => { writes++; return write(...args); };
        const install = () => {
          if (inherited) {
            const prototype = Object.create(Object.getPrototypeOf(target), { write: { value: forwarded } });
            delete target.write;
            Object.setPrototypeOf(target, prototype);
          } else target.write = forwarded;
        };
        if (!late) install();
        const mount = mounted(source, target);
        if (late) install();
        assert.equal(await comparison(mount, "/left/source", mount, "/right/target"), "distinct");
        assert.equal(writes, 0);
        const copied = await runCopy(mount, "/left/source", "/right/target");
        assert.equal(copied.exitCode, 0, copied.stderr);
        assert.equal(writes, Math.ceil(size / 65536));
        assert.deepEqual(await readFuseFile(target, "/target"), payload);
        assert.equal(await comparison(mount, "/right/target", mount, "/alias/target"), "same");
        const alias = await runCopy(mount, "/alias/target", "/right/target");
        assert.equal(alias.exitCode, 1);
        assert.match(alias.stderr, /same file/u);
        assert.equal(writes, Math.ceil(size / 65536));
        assert.deepEqual(await readFuseFile(source, "/source"), payload);
        assert.deepEqual(await readFuseFile(source, "/keep"), sourceBytes);
        assert.deepEqual((await readFuseDirectory(target, "/")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
      });
    }
  }

  test(`${kind} comparison resolves identity before acquiring the read handle`, async () => {
    const store = new MockS3Client({ buckets: ["bucket"] });
    const source = adapter(kind, store, "left"), target = createMemoryFuseFileSystem();
    await writeFuseFile(source, "/source", sourceBytes);
    await writeFuseFile(target, "/target", targetBytes);
    let opens = 0;
    const open = source.open.bind(source);
    source.open = (...args) => { opens++; return open(...args); };
    const mount = mounted(source, target);
    assert.equal(await comparison(mount, "/left/source", mount, "/right/target"), "distinct");
    assert.equal(opens, 0);
    const copied = await runCopy(mount, "/left/source", "/right/target");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(opens, 1);
    assert.deepEqual(await readFuseFile(target, "/target"), sourceBytes);
  });

  test(`${kind} remapped lookups without registered identity refuse unproven overwrites`, async () => {
    const store = new MockS3Client({ buckets: ["bucket"] });
    const backing = adapter(kind, store, "left");
    await writeFuseFile(backing, "/source", sourceBytes);
    await writeFuseFile(backing, "/keep", targetBytes);
    let opens = 0;
    const remapped = opaque(backing, {
      lookup(parent, name, options) {
        return backing.lookup(parent, new TextDecoder().decode(name) === "target" ? bytes("source") : name, options);
      },
      open: async () => { opens++; assert.fail("must reject before acquiring content"); },
    });
    const mount = mounted(backing, remapped);
    assert.equal(await comparison(mount, "/left/source", mount, "/right/target"), "unknown");
    for (const [source, target] of [["/left/source", "/right/target"], ["/right/target", "/left/source"]] as const) {
      const copied = await runCopy(mount, source, target);
      assert.equal(copied.exitCode, 1);
      assert.match(copied.stderr, /ENOTSUP/u);
    }
    assert.equal(opens, 0);
    assert.deepEqual(await readFuseFile(backing, "/source"), sourceBytes);
    assert.deepEqual(await readFuseFile(backing, "/keep"), targetBytes);
  });

  for (const policy of ["inherited", "explicit-distinct", "explicit-denial"] as const) {
    test(`${kind} preserves ${policy} identity through readonly mounts`, async () => {
      const store = new MockS3Client({ buckets: ["bucket"] });
      const source = adapter(kind, store, "left"), target = adapter(kind === "s3" ? "memory" : "s3", store, "right");
      await writeFuseFile(source, "/source", sourceBytes);
      await writeFuseFile(target, "/target", targetBytes);
      const view = policy === "inherited" ? source : { ...source };
      let calls = 0;
      if (policy !== "inherited") registerFuseIdentity(view, (ino, options) => {
        calls++;
        if (policy === "explicit-denial") throw new FsError("EACCES");
        return resolveFuseIdentity(source, ino, options);
      });
      const mount = mounted(createReadOnlyFuseFileSystem(view), target);
      if (policy === "explicit-denial") {
        await assert.rejects(comparison(mount, "/left/source", mount, "/right/target"), { code: "EACCES" });
        assert.equal(calls, 1);
      } else {
        assert.equal(await comparison(mount, "/left/source", mount, "/right/target"), "distinct");
        assert.equal(calls, policy === "inherited" ? 0 : 1);
      }
      const copied = await runCopy(mount, "/left/source", "/right/target");
      assert.equal(copied.exitCode, policy === "explicit-denial" ? 1 : 0, copied.stderr);
      if (policy === "explicit-denial") assert.match(copied.stderr, /EACCES/u);
      assert.deepEqual(await readFuseFile(source, "/source"), sourceBytes);
      assert.deepEqual(await readFuseFile(target, "/target"), policy === "explicit-denial" ? targetBytes : sourceBytes);
    });
  }
}

for (const kind of ["memory", "s3", "webdav"] as const) {
  test(`${kind} late identity failure is not hidden by an earlier comparison`, async () => {
    const store = new MockS3Client({ buckets: ["bucket"] });
    const source = kind === "webdav" ? new MockDav().createIsolatedFileSystem({ baseUrl: "https://dav.test/dav/" }) : adapter(kind, store, "source");
    const target = createMemoryFuseFileSystem();
    await writeFuseFile(source, "/source", sourceBytes);
    await writeFuseFile(target, "/target", targetBytes);
    const mount = mounted(source, target);
    assert.equal(await comparison(mount, "/left/source", mount, "/right/target"), "distinct");
    let calls = 0;
    registerFuseIdentity(source, () => { calls++; throw new FsError("EACCES"); });
    await assert.rejects(comparison(mount, "/left/source", mount, "/right/target"), { code: "EACCES" });
    assert.equal(calls, 1);
    const copied = await runCopy(mount, "/left/source", "/right/target");
    assert.equal(copied.exitCode, 1);
    assert.match(copied.stderr, /EACCES/u);
    assert.ok(calls > 1, "copy must ask the current authority again");
    assert.deepEqual(await readFuseFile(source, "/source"), sourceBytes);
    assert.deepEqual(await readFuseFile(target, "/target"), targetBytes);
  });
}
