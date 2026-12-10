import { registerFuseIdentity, resolveFuseIdentity, resolveFusePath, rootFuseFileSystem } from "@poe-platform/safe-fs/core";
import { createNodeFsBridge } from "@poe-platform/safe-fs/node";
import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, rmdirFusePath, statFusePath, writeFuseFile } from "@poe-platform/safe-bash";
import assert from "node:assert/strict";
import { Shell, ShellLimitError, createMemoryFuseFileSystem, createMountFuseFileSystem, createS3FuseFileSystem, agentCommands, isFsError } from "@poe-platform/safe-bash";
import { createS3HttpTransport, type S3HttpCredentials, type S3HttpRequestFactory } from "@poe-platform/safe-bash/fs/s3/http";

export async function runIndependentWorkflow(options: {
  endpoint: string; bucket: string; prefix: string; credentials: S3HttpCredentials; request: S3HttpRequestFactory;
  oracle: (key: string) => Promise<{ status: number; bytes: Uint8Array }>;
}) {
  const checks: { name: string; kind: string; passed: boolean; error?: string }[] = [];
  const witnesses: { key: string; status: number; bytes: string }[] = [];
  const bytes = Buffer.from(Array.from({ length: 513 }, (_unused, index) => index & 255));
  const replacement = Buffer.from([255, 0, 1, 128, 13, 10]), previous = Buffer.from("previous");
  const transport = createS3HttpTransport({ endpoint: options.endpoint, region: "us-east-1", credentials: options.credentials,
    request: options.request, allowInsecureHttp: true, enableCopy: false, listUrlEncoding: "form",
    verifiedConditionalOperations: { put: true, copy: false, delete: false }, requestTimeoutMs: 5000 });
  const remote = createS3FuseFileSystem({ transport, bucket: options.bucket, prefix: options.prefix + "/", pageSize: 2, allowNonAtomicRename: true });
  await mkdirFusePath(remote, "/data");
  const dataRoot = await resolveFusePath(remote, "/data");
  const alias = rootFuseFileSystem(remote, dataRoot);
  registerFuseIdentity(alias, (ino, control) => resolveFuseIdentity(remote, ino, control));
  const memory = createMemoryFuseFileSystem(); await mkdirFusePath(memory, "/local");
  const mounted = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/remote", core: remote, readOnly: false }, { path: "/alias", core: alias, readOnly: false }]);
  const shell = new Shell({ fs: mounted }).use(agentCommands());
  const check = async (name: string, kind: string, action: () => Promise<void>) => {
    try { await action(); checks.push({ name, kind, passed: true }); }
    catch (error) { checks.push({ name, kind, passed: false, error: error instanceof Error ? error.stack ?? error.message : String(error) }); }
  };
  const native = async (path: string, expected: Uint8Array | undefined) => {
    const key = options.prefix + path;
    const result = await options.oracle(key);
    witnesses.push({ key, status: result.status, bytes: Buffer.from(result.bytes).toString("base64") });
    assert.equal(result.status, expected === undefined ? 404 : 200);
    if (expected !== undefined) assert.deepEqual(Buffer.from(result.bytes), Buffer.from(expected));
  };
  const file = async (path: string, expected: Uint8Array) => { assert.deepEqual(Buffer.from(await readFuseFile(remote, path)), Buffer.from(expected)); await native(path, expected); };
  try {
    await check("truthful effective capabilities", "mechanical", async () => {
      assert.equal(transport.capabilities?.conditionalPut, true); assert.equal(transport.capabilities?.conditionalCopy, true);
      assert.equal(transport.capabilities?.conditionalDelete, false); assert.equal(transport.capabilities?.streamingWrite, false);
      assert.equal(transport.putObjectStream, undefined);
    });
    await check("create directory and exclusive binary file; read exact service bytes", "workflow", async () => {
      await writeFuseFile(remote, "/data/source", bytes, { flag: "wx" });
      await file("/data/source", bytes); await native("/data/", Buffer.alloc(0));
    });
    await check("exclusive collision preserves the old object", "guard", async () => {
      await assert.rejects(writeFuseFile(remote, "/data/source", previous, { flag: "wx" }), error => isFsError(error, "EEXIST")); await file("/data/source", bytes);
    });
    await check("pageSize2 listing preserves Unicode, plus, percent and spaces", "workflow", async () => {
      for (const name of ["alpha", "space +%.txt", "雪"]) await writeFuseFile(remote, `/data/${name}`, bytes);
      assert.deepEqual((await readFuseDirectory(remote, "/data")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source", "alpha", "space +%.txt", "雪"].sort());
      await file("/data/space +%.txt", bytes); await file("/data/雪", bytes);
    });
    await check("actual shell binary pipeline writes through mounted HTTP FS", "workflow", async () => {
      const result = await shell.exec("cat /remote/data/source | base64 | base64 -d > /remote/data/roundtrip");
      assert.equal(result.exitCode, 0, result.stderr); await file("/data/roundtrip", bytes);
    });
    await check("actual shell cp to a missing object", "workflow", async () => {
      const result = await shell.exec("cp /remote/data/source /remote/data/copied"); assert.equal(result.exitCode, 0, result.stderr); await file("/data/copied", bytes);
    });
    await check("actual shell cp overwrites a known distinct existing object", "workflow", async () => {
      await writeFuseFile(remote, "/data/existing", previous);
      const result = await shell.exec("cp /remote/data/source /remote/data/existing"); assert.equal(result.exitCode, 0, result.stderr); await file("/data/existing", bytes); await file("/data/source", bytes);
    });
    await check("overwrite changes source while earlier copy remains a snapshot", "workflow", async () => {
      await writeFuseFile(remote, "/data/source", replacement); await file("/data/source", replacement); await file("/data/copied", bytes);
    });
    await check("exclusive direct copy refuses an existing destination", "guard", async () => {
      await assert.rejects(createNodeFsBridge(remote).copyFile("/data/source", "/data/copied", 1), error => isFsError(error, "EEXIST")); await file("/data/copied", bytes);
    });
    await check("retained namespace root protects an overlapping mount alias", "guard", async () => {
      const result = await shell.exec("cp /remote/data/source /alias/source"); assert.notEqual(result.exitCode, 0); await file("/data/source", replacement);
    });
    await check("HTTP source streams through shell into an independent memory mount", "workflow", async () => {
      const result = await shell.exec("cat /remote/data/source > /local/captured"); assert.equal(result.exitCode, 0, result.stderr); assert.deepEqual(Buffer.from(await readFuseFile(memory, "/local/captured")), replacement); await file("/data/source", replacement);
    });
    await check("ordinary command deletion removes the actual object", "workflow", async () => {
      const result = await shell.exec("rm /remote/data/roundtrip"); assert.equal(result.exitCode, 0, result.stderr); await native("/data/roundtrip", undefined);
      await assert.rejects(statFusePath(remote, "/data/roundtrip"), error => isFsError(error, "ENOENT"));
    });
    await check("declared guarded rename refusal preserves both names and bytes", "refusal", async () => {
      await writeFuseFile(remote, "/data/move-target", previous);
      await assert.rejects(renameFusePath(remote, "/data/source", "/data/move-target"), error => isFsError(error, "ENOTSUP"));
      const result = await shell.exec("mv /remote/data/source /remote/data/move-target"); assert.notEqual(result.exitCode, 0);
      await file("/data/source", replacement); await file("/data/move-target", previous);
    });
    await check("safe rmdir remains an explicit backend refusal", "refusal", async () => {
      await mkdirFusePath(remote, "/empty"); await assert.rejects(rmdirFusePath(remote, "/empty"), error => isFsError(error, "ENOTSUP")); await native("/empty/", Buffer.alloc(0));
    });
    await check("caller pre-abort does not publish new object bytes", "guard", async () => {
      const controller = new AbortController(), reason = new Error("independent cancellation"); controller.abort(reason);
      await assert.rejects(writeFuseFile(remote, "/data/source", previous, { signal: controller.signal }), error => error === reason); await file("/data/source", replacement);
    });
    await check("actual shell output budget remains active through HTTP reads", "guard", async () => {
      await assert.rejects(shell.exec("cat /remote/data/source", { limits: { maxOutputBytes: 3 } }), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes"); await file("/data/source", replacement);
    });
  } finally { await shell.dispose(); await mounted.destroy(); await dataRoot.forget(); await remote.destroy(); await memory.destroy(); }
  return { checks, witnesses, total: checks.length, passed: checks.filter(check => check.passed).length,
    workflows: checks.filter(check => check.kind === "workflow").length, guardedMove: false, safeRmdir: false,
    authority: "Retained roots of one native S3 namespace prove its overlapping views; independent serialized transports have no cross-store identity authority." };
}
