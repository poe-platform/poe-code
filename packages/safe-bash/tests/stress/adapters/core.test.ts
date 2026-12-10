import { accessFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readFuseFileStream, removeFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";
import { MockS3Client, createS3FuseFileSystem } from "../../../src/fs/s3/index.js";
import { adapters, binary, cancellation, errno, loopbackDav } from "../../fs/conformance/fixtures.js";
import { PropertyDav } from "../../fs/webdav/property-fixture.js";

for (const adapter of adapters) {
  test(`${adapter.name}: native root ascent stays inside the configured backend`, async (context) => {
    const transport = adapter.name === "s3" ? new MockS3Client({ buckets: ["conformance"], pageSize: 7 }) : undefined;
    const dav = adapter.name === "webdav" ? await loopbackDav(context) : undefined;
    const { fs } = transport ? { fs: createS3FuseFileSystem({ transport, bucket: "conformance", prefix: "isolated", pageSize: 11, allowNonAtomicRename: true }) }
      : dav ?? await adapter.create(context);
    if (transport) await transport.putObject({ Bucket: "conformance", Key: "outside", Body: binary });
    const requestStart = transport?.requests.length ?? 0;
    await writeFuseFile(fs, "/sentinel", binary);
    assert.deepEqual(await readFuseFile(fs, "/../../sentinel"), binary);
    await writeFuseFile(fs, "../../new", new Uint8Array([0, 255]));
    assert.deepEqual(await readFuseFile(fs, "/new"), new Uint8Array([0, 255]));
    assert.deepEqual(await readFuseFile(fs, "/sentinel"), binary);
    if (transport) {
      for (const { input } of transport.requests.slice(requestStart)) {
        assert.equal(input.Bucket, "conformance");
        const key = "Key" in input ? input.Key : "Prefix" in input ? input.Prefix : undefined;
        assert.ok(key === "isolated" || key?.startsWith("isolated/"), JSON.stringify(input));
      }
      assert.deepEqual((await transport.getObject({ Bucket: "conformance", Key: "outside" })).Body, binary);
    }
    if (dav) for (const { url } of dav.mock.requests) {
      assert.equal(new URL(url).origin, new URL(dav.baseUrl).origin);
      assert.ok(new URL(url).pathname.startsWith(new URL(dav.baseUrl).pathname), url);
    }
    context.diagnostic("PATH POLICY: native root ascent clamps without escaping the configured backend");
  });

  test(`${adapter.name}: optional metadata capabilities are exercised or fail closed`, async (context) => {
    const propertyFixture = adapter.name === "webdav" ? await loopbackDav(context) : undefined;
    if (propertyFixture) propertyFixture.fixture.intercept = new PropertyDav().fetch;
    const { fs } = propertyFixture ?? await adapter.create(context);
    await writeFuseFile(fs, "/file", binary);
    if ((await statFusePath(fs, "/file")).permissions) {
      assert.ok(fs.setattr);
      await setattrFusePath(fs, "/file", { mode: 0o600 });
      assert.equal((await statFusePath(fs, "/file")).mode! & 0o777, 0o600);
    } else {
      assert.equal((await statFusePath(fs, "/file")).permissions, false);
      await assert.rejects(setattrFusePath(fs, "/file", { mode: 0o600 }), errno("ENOTSUP"));
      if (adapter.name === "s3") {
        await writeFuseFile(fs, "/mode", binary, { mode: 0o600 });
        assert.equal((await statFusePath(fs, "/mode")).mode! & 0o7777, 0o600);
        assert.deepEqual(await readFuseFile(fs, "/mode"), binary);
        await assert.rejects(accessFusePath(fs, "/file", 1), errno("EACCES"));
        await mkdirFusePath(fs, "/directory", { mode: 0 });
        await accessFusePath(fs, "/directory", 1);
        context.diagnostic("APPROVED S3 PROFILE: advisory modes, unsupported chmod, denied file execution, permitted directory traversal; no permission enforcement");
      } else {
        await assert.rejects(writeFuseFile(fs, "/mode", binary, { mode: 0o600 }), errno("ENOTSUP"));
        await assert.rejects(accessFusePath(fs, "/file", 1), errno("ENOTSUP"));
        context.diagnostic("CAPABILITY GAP: permissions, creation modes, execute access checks unsupported");
      }
    }
    assert.ok(fs.setattr);
    const atimeNs = adapter.name === "real" ? BigInt(Math.floor(Date.now() / 1000) + 86400) * 1000000000n : 10000000000n;
    await setattrFusePath(fs, "/file", { atimeNs, mtimeNs: 20000000000n });
    const stat = await statFusePath(fs, "/file");
    assert.equal(stat.atimeNs, atimeNs);
    assert.equal(stat.mtimeNs, 20000000000n);
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
  });

  test(`${adapter.name}: optional truncate preserves exact bytes or rejects without mutation`, async (context) => {
    const { fs } = await adapter.create(context);
    await writeFuseFile(fs, "/file", binary.slice(0, 16));
    if (!fs.setattr) {
      context.diagnostic("CAPABILITY GAP: optional setattr absent; no dedicated resize capability flag");
      assert.deepEqual(await readFuseFile(fs, "/file"), binary.slice(0, 16));
      return;
    }
    await setattrFusePath(fs, "/file", { size: 8n });
    assert.deepEqual(await readFuseFile(fs, "/file"), binary.slice(0, 8));
    await setattrFusePath(fs, "/file", { size: 12n });
    assert.deepEqual(await readFuseFile(fs, "/file"), new Uint8Array([...binary.slice(0, 8), 0, 0, 0, 0]));
    await assert.rejects(setattrFusePath(fs, "/file", { size: -1n }), errno("EINVAL"));
    assert.equal((await statFusePath(fs, "/file")).size, 12n);
    assert.deepEqual(await readFuseFile(fs, "/file"), new Uint8Array([...binary.slice(0, 8), 0, 0, 0, 0]));
  });
}

for (const adapter of adapters.filter((candidate) => candidate.name === "memory" || candidate.name === "real")) {
  test(`${adapter.name}: cancellation between stream reads closes the iterator`, async (context) => {
    const { fs } = await adapter.create(context);
    assert.ok(fs.read);
    await writeFuseFile(fs, "/file", binary);
    const controller = new AbortController();
    const reason = new Error("cancel after first chunk");
    const iterator = readFuseFileStream(fs, "/file", { chunkSize: 64, signal: controller.signal })[Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.deepEqual(first.value, binary.slice(0, 64));
    controller.abort(reason);
    await assert.rejects(iterator.next(), cancellation(controller.signal));
    assert.equal((await iterator.next()).done, true);
    assert.deepEqual(await readFuseFile(fs, "/file"), binary);
  });

  test(`${adapter.name}: cancellation during streaming write does not consume post-abort bytes`, async (context) => {
    const { fs } = await adapter.create(context);
    assert.ok(fs.write);
    const controller = new AbortController();
    const reason = new Error("cancel during producer resume");
    let closed = false;
    let consumedAfterAbort = false;
    const source = (async function* () {
      try {
        yield binary.slice(0, 64);
        controller.abort(reason);
        yield new Uint8Array([99]);
        consumedAfterAbort = true;
      } finally { closed = true; }
    })();
    await assert.rejects(writeFuseFile(fs, "/partial", source, { signal: controller.signal }), cancellation(controller.signal));
    assert.equal(closed, true);
    assert.equal(consumedAfterAbort, false);
    const exists = (await readFuseDirectory(fs, "/")).some((entry) => Buffer.from(entry.name).toString("utf8") === "partial");
    if (exists) {
      const actual = await readFuseFile(fs, "/partial");
      assert.ok(actual.length <= 64);
      assert.deepEqual(actual, binary.slice(0, actual.length));
    }
  });

  test(`${adapter.name}: symlink dot-dot resolution and directory unlink preserve targets`, async (context) => {
    const { fs } = await adapter.create(context);
    assert.ok(fs.symlink);
    await mkdirFusePath(fs, "/target/nested", { recursive: true });
    await writeFuseFile(fs, "/target/file", binary);
    await symlinkFusePath(fs, "/target/nested", "/alias");
    assert.deepEqual(await readFuseFile(fs, "/alias/../file"), binary);
    await removeFusePath(fs, "/alias", { recursive: true });
    assert.deepEqual(await readFuseFile(fs, "/target/file"), binary);
    assert.equal((await statFusePath(fs, "/target/nested")).type, "directory");
  });
}

test("real: preexisting host symlink cannot escape a disposable sandbox", async (context) => {
  const fixture = await adapters[1].create(context);
  assert.ok(fixture.root);
  const sandbox = join(fixture.root, "sandbox");
  const secret = join(fixture.root, "secret");
  await mkdir(sandbox);
  await writeFile(secret, binary);
  await symlink("../secret", join(sandbox, "escape"));
  const fs = await openRealFuseFileSystem(sandbox);
  context.after(() => fs.destroy());
  let opens = 0, reads = 0;
  const open = fs.open.bind(fs), read = fs.read.bind(fs);
  fs.open = (...args) => { opens++; return open(...args); };
  fs.read = (...args) => { reads++; return read(...args); };
  await assert.rejects(readFuseFile(fs, "/escape"), errno("ENOENT"));
  assert.equal(opens, 0);
  assert.equal(reads, 0);
  await writeFuseFile(fs, "/escape", new Uint8Array());
  assert.deepEqual(new Uint8Array(await readFile(join(sandbox, "secret"))), new Uint8Array());
  assert.equal((await statFusePath(fs, "/escape", { followFinal: false })).type, "symlink");
  await removeFusePath(fs, "/escape");
  assert.deepEqual(new Uint8Array(await readFile(secret)), binary);
});
