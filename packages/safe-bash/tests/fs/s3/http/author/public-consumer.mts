import { compareFuseInodes, registerFuseIdentity, resolveFuseIdentity, resolveFusePath, rootFuseFileSystem } from "@poe-platform/safe-fs/core";
import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, writeFuseFile } from "@poe-platform/safe-bash";
import assert from "node:assert/strict";
import {
  FsError, createMemoryFuseFileSystem, createMountFuseFileSystem, Shell, isFsError, standardCommands,
  createS3HttpTransport as rootCreateS3HttpTransport,
  type FuseFileSystem, type FsOptions,
} from "@poe-platform/safe-bash";
import {
  createS3FuseFileSystem,
} from "@poe-platform/safe-bash/fs/s3";
import { createS3HttpTransport, type S3HttpCredentials } from "@poe-platform/safe-bash/fs/s3/http";

assert.equal(rootCreateS3HttpTransport, createS3HttpTransport, "root and HTTP subpath export the same factory");

export interface PublicS3ExampleOptions {
  readonly endpoint: string;
  readonly region: string;
  readonly credentials: S3HttpCredentials;
  readonly bucket: string;
  readonly prefix: string;
  readonly verifiedConditionalPut: true;
  readonly allowInsecureHttp?: boolean;
  readonly listUrlEncoding?: "percent" | "form";
  readonly signal?: AbortSignal;
}

export interface PublicS3ExampleResult {
  readonly bucket: string;
  readonly prefix: string;
  readonly checks: readonly string[];
  readonly sourceBytes: readonly number[];
  readonly copiedBytes: readonly number[];
  readonly workEntries: readonly string[];
  readonly nativeConditionalCopy: false;
  readonly effectiveConditionalCopy: true;
  readonly conditionalDelete: false;
  readonly atomicRename: false;
  readonly move: {
    readonly supported: false;
    readonly code: "ENOTSUP";
    readonly sourcePreserved: true;
    readonly targetPreserved: true;
  };
}

export async function runPublicS3Example(options: PublicS3ExampleOptions): Promise<PublicS3ExampleResult> {
  if (options.verifiedConditionalPut !== true) throw new FsError("EINVAL", { message: "this example requires independently verified conditional PUT" });
  if (typeof options.prefix !== "string" || !options.prefix || options.prefix.startsWith("/")
    || options.prefix.endsWith("/") || options.prefix.includes("\0")
    || options.prefix.split("/").some(part => !part || part === "." || part === "..")) {
    throw new FsError("EINVAL", { message: "supply a fresh canonical relative prefix without a trailing slash" });
  }
  const namespacePrefix = `${options.prefix}/`;
  const operationOptions: FsOptions = options.signal ? { signal: options.signal } : {};
  const requestOptions = options.signal ? { abortSignal: options.signal } : {};
  const transport = createS3HttpTransport({ endpoint: options.endpoint, region: options.region,
    credentials: options.credentials, enableCopy: false,
    verifiedConditionalOperations: { put: true, copy: false, delete: false },
    ...(options.allowInsecureHttp === undefined ? {} : { allowInsecureHttp: options.allowInsecureHttp }),
    ...(options.listUrlEncoding === undefined ? {} : { listUrlEncoding: options.listUrlEncoding }),
  });
  const initial = await transport.listObjectsV2({ Bucket: options.bucket, Prefix: namespacePrefix, MaxKeys: 1 }, requestOptions);
  if ((initial.Contents?.length ?? 0) || (initial.CommonPrefixes?.length ?? 0) || initial.IsTruncated) {
    throw new FsError("EEXIST", { message: "example prefix is not empty; use a new isolated prefix" });
  }

  const primary = createS3FuseFileSystem({ transport, bucket: options.bucket, prefix: namespacePrefix, allowNonAtomicRename: true });
  await mkdirFusePath(primary, "/work", operationOptions);
  await mkdirFusePath(primary, "/other", operationOptions);
  const workRoot = await resolveFusePath(primary, "/work", operationOptions);
  const otherRoot = await resolveFusePath(primary, "/other", operationOptions);
  const overlap = rootFuseFileSystem(primary, workRoot);
  const other = rootFuseFileSystem(primary, otherRoot);
  for (const view of [overlap, other]) registerFuseIdentity(view, (ino, control) => resolveFuseIdentity(primary, ino, control));
  const unregistered = createS3FuseFileSystem({ transport, bucket: options.bucket, prefix: namespacePrefix });
  const memory = createMemoryFuseFileSystem();
  const mounted = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/remote", core: primary, readOnly: false }, { path: "/overlap", core: overlap, readOnly: false }, { path: "/other", core: other, readOnly: false }]);
  const shell = new Shell({ fs: mounted }).use(standardCommands());
  const checks: string[] = [];
  const check = async (name: string, action: () => Promise<void>): Promise<void> => { await action(); checks.push(name); };
  const source = new Uint8Array([0, 255, 128, 10, 65]);
  const replacement = new Uint8Array([66, 0, 67, 255]);
  const previous = new Uint8Array([7, 8, 9]);
  const equalBytes = async (filesystem: FuseFileSystem, path: string, expected: Uint8Array): Promise<void> => {
    assert.deepEqual([...await readFuseFile(filesystem, path, operationOptions)], [...expected]);
  };

  try {
  await check("create directories and exclusive binary source", async () => {
    await writeFuseFile(primary, "/work/source", source, { ...operationOptions, flag: "wx" });
    await equalBytes(primary, "/work/source", source);
    await assert.rejects(writeFuseFile(primary, "/work/source", previous, { ...operationOptions, flag: "wx" }), error => isFsError(error, "EEXIST"));
    await equalBytes(primary, "/work/source", source);
  });
  await check("list exact UTF-8, space, plus and percent filename", async () => {
    await writeFuseFile(primary, "/work/雪 space +%", source, { ...operationOptions, flag: "wx" });
    const entries = await readFuseDirectory(primary, "/work", operationOptions);
    assert.deepEqual(entries.map(entry => new TextDecoder().decode(entry.name)).sort(), ["source", "雪 space +%"].sort());
    await equalBytes(primary, "/work/雪 space +%", source);
  });
  await check("mounted same-view copy to missing and existing targets", async () => {
    await writeFuseFile(primary, "/work/existing", previous, { ...operationOptions, flag: "wx" });
    for (const target of ["copy", "existing"]) {
      const result = await shell.exec(`cp /remote/work/source /remote/work/${target}`, operationOptions);
      assert.equal(result.exitCode, 0, result.stderr);
      await equalBytes(primary, `/work/${target}`, source);
    }
    await equalBytes(primary, "/work/source", source);
  });
  await check("overwrite, read back and preserve earlier copied snapshot", async () => {
    await writeFuseFile(primary, "/work/source", replacement, operationOptions);
    await equalBytes(primary, "/work/source", replacement);
    await equalBytes(primary, "/work/copy", source);
  });
  await check("retained namespace roots recognize distinct registered prefix views", async () => {
    await writeFuseFile(other, "/target", previous, { ...operationOptions, flag: "wx" });
    {
      const left = await resolveFusePath(primary, "/work/source", operationOptions), right = await resolveFusePath(other, "/target", operationOptions);
      try { assert.equal(await compareFuseInodes(primary, left.ino, other, right.ino, operationOptions), false); }
      finally { await left.forget(); await right.forget(); }
    }
    const result = await shell.exec("cp /remote/work/source /other/target", operationOptions);
    assert.equal(result.exitCode, 0, result.stderr);
    await equalBytes(other, "/target", replacement);
    await equalBytes(primary, "/work/source", replacement);
  });
  await check("overlapping retained namespace roots identify aliases and protect bytes", async () => {
    {
      const left = await resolveFusePath(primary, "/work/source", operationOptions), right = await resolveFusePath(overlap, "/source", operationOptions);
      try { assert.equal(await compareFuseInodes(primary, left.ino, overlap, right.ino, operationOptions), true); }
      finally { await left.forget(); await right.forget(); }
    }
    const result = await shell.exec("cp /remote/work/source /overlap/source", operationOptions);
    assert.notEqual(result.exitCode, 0);
    await equalBytes(primary, "/work/source", replacement);
    await equalBytes(overlap, "/source", replacement);
  });
  await check("unregistered and cross-provider views remain unknown", async () => {
    await writeFuseFile(memory, "/local", previous, operationOptions);
    {
      const left = await resolveFusePath(primary, "/work/source", operationOptions), right = await resolveFusePath(unregistered, "/work/existing", operationOptions);
      try { assert.equal(await compareFuseInodes(primary, left.ino, unregistered, right.ino, operationOptions), undefined); }
      finally { await left.forget(); await right.forget(); }
    }
    {
      const left = await resolveFusePath(primary, "/work/source", operationOptions), right = await resolveFusePath(memory, "/local", operationOptions);
      try { assert.equal(await compareFuseInodes(primary, left.ino, memory, right.ino, operationOptions), undefined); }
      finally { await left.forget(); await right.forget(); }
    }
    const result = await shell.exec("cp /remote/work/source /local", operationOptions);
    assert.notEqual(result.exitCode, 0);
    await equalBytes(memory, "/local", previous);
    await equalBytes(primary, "/work/source", replacement);
  });
  await check("fresh missing metadata and caller cancellation propagate", async () => {
    await assert.rejects(resolveFusePath(primary, "/work/missing", operationOptions), error => isFsError(error, "ENOENT"));
    const controller = new AbortController();
    const reason = new FsError("EACCES", { message: "explicit example cancellation" });
    controller.abort(reason);
    await assert.rejects(resolveFusePath(primary, "/work/source", { signal: controller.signal }), error => error === reason);
    await equalBytes(primary, "/work/source", replacement);
  });
  await check("unsupported guarded move reports ENOTSUP and preserves both names and bytes", async () => {
    await writeFuseFile(primary, "/work/move-target", previous, { ...operationOptions, flag: "wx" });
    assert.equal(transport.capabilities?.conditionalDelete, false);
    await assert.rejects(renameFusePath(primary, "/work/source", "/work/move-target", operationOptions), error => isFsError(error, "ENOTSUP"));
    const result = await shell.exec("mv /remote/work/source /remote/work/move-target", operationOptions);
    assert.notEqual(result.exitCode, 0);
    await equalBytes(primary, "/work/source", replacement);
    await equalBytes(primary, "/work/move-target", previous);
  });
  assert.equal(transport.capabilities?.conditionalCopy, true);
  options.signal?.throwIfAborted();
  const workEntries = (await readFuseDirectory(primary, "/work", operationOptions)).map(entry => new TextDecoder().decode(entry.name)).sort();
  assert.deepEqual(workEntries, ["source", "copy", "existing", "move-target", "雪 space +%"].sort());
  return { bucket: options.bucket, prefix: options.prefix, checks, sourceBytes: [...replacement], copiedBytes: [...source], workEntries,
    nativeConditionalCopy: false, effectiveConditionalCopy: true, conditionalDelete: false, atomicRename: false,
    move: { supported: false, code: "ENOTSUP", sourcePreserved: true, targetPreserved: true } };
  } finally {
    await shell.dispose(); await mounted.destroy();
    await workRoot.forget(); await otherRoot.forget();
    await primary.destroy(); await unregistered.destroy(); await memory.destroy();
  }
}
