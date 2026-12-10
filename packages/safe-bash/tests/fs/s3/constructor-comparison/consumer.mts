import { compareFuseInodes, registerFuseIdentity, resolveFuseIdentity, resolveFusePath, rootFuseFileSystem } from "@poe-platform/safe-fs/core";
import { createNodeFsBridge } from "@poe-platform/safe-fs/node";
import { mkdirFusePath, readFuseFile, removeFusePath, statFusePath, writeFuseFile } from "@poe-platform/safe-bash";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FsError, createMemoryFuseFileSystem, createMountFuseFileSystem, createS3FuseFileSystem, S3ServiceError, Shell, standardCommands,
  type FuseFileSystem, type FsOptions, type S3HeadOutput, type S3RequestOptions, type S3Transport,
} from "@poe-platform/safe-bash";

const payload = new Uint8Array([0, 255, 128, 10, 65]);
const previous = new Uint8Array([7, 0, 8]);

async function application() {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/objects/nested", { recursive: true });
  await writeFuseFile(backing, "/objects/nested/source", payload);
  await writeFuseFile(backing, "/objects/nested/target", previous);
  await writeFuseFile(backing, "/objects/nested/keep", previous);
  const versions = new Map([["nested/source", 1], ["nested/target", 1], ["nested/keep", 1]]);
  const requests: string[] = [];
  const deletions: unknown[] = [];
  const optionsFor = (options?: S3RequestOptions): FsOptions => options?.abortSignal ? { signal: options.abortSignal } : {};
  const actualPath = (key: string) => `/objects/${key}`;
  const head = async (key: string, options?: S3RequestOptions): Promise<S3HeadOutput> => {
    options?.abortSignal?.throwIfAborted();
    if (!versions.has(key)) throw new S3ServiceError("NoSuchKey", 404);
    const stat = await statFusePath(backing, actualPath(key), optionsFor(options));
    const decoded = JSON.parse(JSON.stringify({ ContentLength: Number(stat.size), LastModified: new Date(Number(stat.mtimeNs! / 1_000_000n)), ETag: `"v${versions.get(key)}"` })) as {
      ContentLength: number; LastModified: string; ETag: string;
    };
    return { ...decoded, LastModified: new Date(decoded.LastModified) };
  };
  const transport: S3Transport = {
    capabilities: { conditionalPut: true, conditionalDelete: true },
    async headObject(input, options) { requests.push("HEAD"); return head(input.Key, options); },
    async getObject(input, options) {
      requests.push("GET");
      return { ...await head(input.Key, options), Body: await readFuseFile(backing, actualPath(input.Key), optionsFor(options)) };
    },
    async putObject(input, options) {
      requests.push("PUT");
      options?.abortSignal?.throwIfAborted();
      if (input.IfMatch !== undefined && input.IfMatch !== `"v${versions.get(input.Key)}"`) throw new S3ServiceError("PreconditionFailed", 412);
      if (input.IfNoneMatch === "*" && versions.has(input.Key)) throw new S3ServiceError("PreconditionFailed", 412);
      await writeFuseFile(backing, actualPath(input.Key), input.Body, { ...optionsFor(options), flag: input.IfNoneMatch === "*" ? "wx" : "w" });
      versions.set(input.Key, (versions.get(input.Key) ?? 0) + 1);
      return { ETag: `"v${versions.get(input.Key)}"` };
    },
    async deleteObject(input, options) {
      requests.push("DELETE");
      deletions.push(input);
      options?.abortSignal?.throwIfAborted();
      if (input.IfMatch !== undefined && input.IfMatch !== `"v${versions.get(input.Key)}"`) throw new S3ServiceError("PreconditionFailed", 412);
      await removeFusePath(backing, actualPath(input.Key), optionsFor(options));
      versions.delete(input.Key);
      return {};
    },
    async copyObject() { throw new S3ServiceError("NotImplemented", 501); },
    async listObjectsV2(input, options) {
      requests.push("LIST");
      options?.abortSignal?.throwIfAborted();
      const prefix = input.Prefix ?? "";
      const objects = new Set<string>();
      const directories = new Set<string>();
      for (const key of [...versions.keys()].sort()) {
        if (!key.startsWith(prefix)) continue;
        const delimiter = input.Delimiter ? key.indexOf(input.Delimiter, prefix.length) : -1;
        if (delimiter < 0) objects.add(key);
        else directories.add(key.slice(0, delimiter + input.Delimiter!.length));
      }
      const entries = [...objects].map(key => ({ key, directory: false })).concat([...directories].map(key => ({ key, directory: true })));
      entries.sort((left, right) => left.key.localeCompare(right.key));
      const start = Number(input.ContinuationToken ?? 0);
      const page = entries.slice(start, start + (input.MaxKeys ?? 1000));
      const next = start + page.length;
      return {
        Contents: await Promise.all(page.filter(entry => !entry.directory).map(async entry => ({ Key: entry.key, Size: (await head(entry.key, options)).ContentLength! }))),
        CommonPrefixes: page.filter(entry => entry.directory).map(entry => ({ Prefix: entry.key })),
        IsTruncated: next < entries.length,
        ...(next < entries.length ? { NextContinuationToken: String(next) } : {}),
      };
    },
  };
  const shared = createS3FuseFileSystem({ bucket: "objects", transport });
  const views: FuseFileSystem[] = [];
  const roots: Awaited<ReturnType<typeof resolveFusePath>>[] = [];
  const make = async (prefix: string, authority: boolean) => {
    if (!authority) {
      const filesystem = createS3FuseFileSystem({ bucket: "objects", prefix, transport });
      views.push(filesystem);
      return filesystem;
    }
    const root = await resolveFusePath(shared, prefix ? "/" + prefix : "/");
    roots.push(root);
    const filesystem = rootFuseFileSystem(shared, root);
    registerFuseIdentity(filesystem, (ino, options) => resolveFuseIdentity(shared, ino, options));
    return filesystem;
  };
  const dispose = async () => {
    await Promise.all(roots.map(root => root.forget()));
    await Promise.all(views.map(view => view.destroy()));
    await shared.destroy(); await backing.destroy();
  };
  return { backing, requests, deletions, make, dispose };

}

for (const command of ["cp", "mv"] as const) for (const authority of [true, false]) {
  test(`public built package: serialized SDK ${command}, authority ${authority}`, async t => {
    const app = await application();
    t.after(app.dispose);
    const first = await app.make("", authority);
    const second = await app.make("nested", authority);
    const filesystem = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/first", core: first, readOnly: false }, { path: "/second", core: second, readOnly: false }]);
    const offset = app.requests.length;
    const left = await resolveFusePath(filesystem, "/first/nested/source"), right = await resolveFusePath(filesystem, "/second/target");
    try { assert.equal(await compareFuseInodes(filesystem, left.ino, filesystem, right.ino, {}), authority ? false : undefined); }
    finally { await left.forget(); await right.forget(); }
    assert.ok(app.requests.slice(offset).every(operation => operation === "HEAD" || operation === "LIST"));
    const result = await new Shell({ fs: filesystem }).use(standardCommands()).exec(`${command} /first/nested/source /second/target`);
    if (authority && command === "cp") assert.equal(result.exitCode, 0, result.stderr);
    else if (authority) {
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "mv: ENOTSUP: conditional source removal unavailable '/first/nested/source'\n");
      assert.ok(app.requests.slice(offset).every(operation => operation === "HEAD" || operation === "LIST"));
    }
    else {
      assert.notEqual(result.exitCode, 0);
      assert.ok(app.requests.slice(offset).every(operation => operation === "HEAD" || operation === "LIST"));
      await assert.rejects(createNodeFsBridge(filesystem).copyFile("/first/nested/source", "/second/target"), { code: "ENOTSUP" });
    }
    assert.deepEqual(await readFuseFile(app.backing, "/objects/nested/target"), authority && command === "cp" ? payload : previous);
    assert.deepEqual(await readFuseFile(app.backing, "/objects/nested/keep"), previous);
    assert.deepEqual(await readFuseFile(app.backing, "/objects/nested/source"), payload);
  });
}


test("public built package: provider-root SDK move conditionally removes its source", async t => {
  const app = await application();
  t.after(app.dispose);
  const remote = await app.make("nested", false);
  const local = createMemoryFuseFileSystem();
  const filesystem = createMountFuseFileSystem([{ path: "/", core: local, readOnly: false }, { path: "/remote", core: remote, readOnly: false }]);
  const result = await new Shell({ fs: filesystem }).use(standardCommands()).exec("mv /remote/source /new");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(local, "/new"), payload);
  await assert.rejects(statFusePath(app.backing, "/objects/nested/source"), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(app.backing, "/objects/nested/target"), previous);
  assert.deepEqual(await readFuseFile(app.backing, "/objects/nested/keep"), previous);
  assert.deepEqual(app.deletions, [{ Bucket: "objects", Key: "nested/source", IfMatch: '"v1"' }]);
});

test("public built package: overlapping retained SDK views remain aliases; serialized transport cannot prove its Memory backing", async t => {
  const app = await application();
  t.after(app.dispose);
  const first = await app.make("", true);
  const second = await app.make("nested", true);
  const filesystem = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/first", core: first, readOnly: false }, { path: "/second", core: second, readOnly: false }, { path: "/actual", core: app.backing, readOnly: false }]);
  const offset = app.requests.length;
  {
    const left = await resolveFusePath(filesystem, "/first/nested/source"), right = await resolveFusePath(filesystem, "/second/source");
    try { assert.equal(await compareFuseInodes(filesystem, left.ino, filesystem, right.ino, {}), true); }
    finally { await left.forget(); await right.forget(); }
  }
  {
    const left = await resolveFusePath(filesystem, "/second/source"), right = await resolveFusePath(filesystem, "/actual/objects/nested/source");
    try { assert.equal(await compareFuseInodes(filesystem, left.ino, filesystem, right.ino, {}), undefined); }
    finally { await left.forget(); await right.forget(); }
  }
  await assert.rejects(createNodeFsBridge(filesystem).copyFile("/first/nested/source", "/second/source"), { code: "EINVAL" });
  await assert.rejects(createNodeFsBridge(filesystem).copyFile("/second/source", "/actual/objects/nested/source"), { code: "ENOTSUP" });
  const result = await new Shell({ fs: filesystem }).use(standardCommands()).exec("mv /first/nested/source /second/source");
  assert.notEqual(result.exitCode, 0);
  assert.ok(app.requests.slice(offset).every(operation => operation === "HEAD" || operation === "LIST"));
  assert.deepEqual(await readFuseFile(app.backing, "/objects/nested/source"), payload);
});

test("public built package: resolver leaves an unregistered backing relationship unknown", async t => {
  const app = await application();
  t.after(app.dispose);
  const remote = await app.make("nested", true);
  const unregistered = createMemoryFuseFileSystem();
  await writeFuseFile(unregistered, "/target", previous);
  const filesystem = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/first", core: remote, readOnly: false }, { path: "/second", core: unregistered, readOnly: false }]);
  {
    const left = await resolveFusePath(filesystem, "/first/source"), right = await resolveFusePath(filesystem, "/second/target");
    try { assert.equal(await compareFuseInodes(filesystem, left.ino, filesystem, right.ino, {}), undefined); }
    finally { await left.forget(); await right.forget(); }
  }
  await assert.rejects(createNodeFsBridge(filesystem).copyFile("/first/source", "/second/target"), (error: unknown) => error instanceof FsError && error.code === "ENOTSUP");
  assert.deepEqual(await readFuseFile(unregistered, "/target"), previous);
  assert.deepEqual(await readFuseFile(app.backing, "/objects/nested/source"), payload);
});
