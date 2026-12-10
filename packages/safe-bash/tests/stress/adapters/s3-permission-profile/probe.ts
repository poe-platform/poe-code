import assert from "node:assert/strict";
import { FsError } from "../../../../src/contracts/errors.js";
import { accessFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { MockS3Client, createS3FuseFileSystem, S3ServiceError } from "../../../../src/fs/s3/index.js";
import type { MockS3Operation } from "../../../../src/fs/s3/index.js";

const observations: unknown[] = [];
const binary = new Uint8Array([0, 255, 17, 128]);
const replacement = new Uint8Array([42, 0]);
let denied: MockS3Operation | undefined;
let abortDuring: MockS3Operation | undefined;
let activeController: AbortController | undefined;
const client = new MockS3Client({
  buckets: ["bucket"], now: () => new Date("2026-08-26T00:00:00Z"),
  authorize(request) {
    if (request.operation === denied) throw new S3ServiceError("AccessDenied", 403);
    if (request.operation === abortDuring) activeController?.abort(new FsError("ENOENT"));
  },
});
const options = { bucket: "bucket", prefix: "profile", transport: client };
const fs = createS3FuseFileSystem(options);
const fresh = createS3FuseFileSystem(options);

async function observe(name: string, action: () => Promise<unknown>, expectedCode?: string) {
  const start = client.requests.length;
  let value: unknown;
  let failure: unknown;
  try { value = await action(); } catch (error) { failure = error; }
  const requests = client.requests.slice(start);
  observations.push({
    name, resolved: failure === undefined, value: value ?? null,
    error: failure instanceof FsError
      ? { typedFsError: true, code: failure.code, path: failure.path, syscall: failure.syscall }
      : failure === undefined ? null : String(failure),
    requestCount: requests.length,
    requests: requests.map(({ operation, input }) => ({ operation, input })),
  });
  if (expectedCode === undefined) assert.equal(failure, undefined, name);
  else {
    assert.ok(failure instanceof FsError, name);
    assert.equal(failure.code, expectedCode, name);
  }
  return requests;
}

async function inspect(path: string, expected: Uint8Array, mode: number) {
  await observe(`fresh stat/lstat/read ${path}`, async () => {
    const stat = await statFusePath(fresh, path);
    assert.equal(typeof stat.mode, "number");
    assert.equal(stat.mode! & 0o7777, mode);
    assert.equal(stat.type, "file");
    assert.equal(stat.size, BigInt(expected.length));
    assert.deepEqual(await statFusePath(fresh, path, { followFinal: false }), stat);
    const bytes = await readFuseFile(fresh, path, { maxBytes: 64 });
    assert.deepEqual(bytes, expected);
    const raw = await client.getObject({ Bucket: "bucket", Key: `profile${path}` });
    assert.deepEqual(raw.Body, expected);
    assert.equal(raw.Metadata?.["virtual-bash-mode"], String(mode));
    return { stat, bytes, rawMetadata: raw.Metadata };
  });
}

assert.equal((await fs.getattr(fs.root)).permissions, false);
for (const mode of [0o0000, 0o0600, 0o0755]) {
  for (const flag of ["w", "wx", "a", "ax"] as const) {
    const path = `/mode-${mode.toString(8)}-${flag}`;
    const created = await observe(`OBSERVED creation mode=${mode.toString(8)} flag=${flag}`, () => writeFuseFile(fs, path, binary, { mode, flag }));
    assert.ok(created.every(request => ["headObject", "listObjectsV2", "putObject"].includes(request.operation)));
    const put = created.filter(request => request.operation === "putObject");
    assert.equal(put.length, 2);
    assert.equal((put[0]!.input as { IfNoneMatch?: string }).IfNoneMatch, "*");
    assert.deepEqual((put[0]!.input as { Body: Uint8Array }).Body, new Uint8Array());
    assert.equal(typeof (put[1]!.input as { IfMatch?: string }).IfMatch, "string");
    assert.deepEqual((put[1]!.input as { Body: Uint8Array }).Body, binary);
    await inspect(path, binary, mode);
    for (const [name, accessMode] of [["F_OK", 0], ["R_OK", 4], ["W_OK", 2], ["X_OK", 1]] as const) {
      const requests = await observe(`OBSERVED ${name} ${path}`, () => accessFusePath(fresh, path, accessMode), accessMode === 1 ? "EACCES" : undefined);
      assert.ok(requests.length > 0);
      assert.ok(requests.every(request => request.operation === "headObject" || request.operation === "listObjectsV2"));
    }
    const exclusive = flag === "wx" || flag === "ax";
    const rewritten = await observe(`existing mode ignored flag=${flag} ${path}`, () => writeFuseFile(fs, path, replacement, { flag, mode: 0o777 }), exclusive ? "EEXIST" : undefined);
    if (exclusive) assert.equal(rewritten.filter(request => request.operation === "putObject").length, 0);
    await inspect(path, exclusive ? binary : flag === "w" ? replacement : new Uint8Array([...binary, ...replacement]), mode);
  }
}

for (const mode of [0o0000, 0o0700]) {
  const path = `/dir-${mode.toString(8)}`;
  const created = await observe(`OBSERVED directory creation mode=${mode.toString(8)}`, () => mkdirFusePath(fs, path, { mode }));
  assert.equal(created.filter(request => request.operation === "putObject").length, 1);
  await observe(`OBSERVED directory stat/readdir mode=${mode.toString(8)}`, async () => {
    const stat = await statFusePath(fresh, path);
    assert.equal(typeof stat.mode, "number");
    assert.equal(stat.mode! & 0o7777, mode);
    assert.equal(stat.type, "directory");
    assert.deepEqual(await readFuseDirectory(fresh, path), []);
    await writeFuseFile(fresh, `${path}/child`, binary);
    assert.deepEqual((await readFuseDirectory(fresh, path)).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type })), [{ name: "child", type: "file" }]);
    assert.deepEqual(await readFuseFile(fresh, `${path}/child`, { maxBytes: 64 }), binary);
    return { stat, entries: await readFuseDirectory(fresh, path) };
  });
  for (const accessMode of [0, 1, 2, 4, 7]) {
    const requests = await observe(`OBSERVED directory access=${accessMode} mode=${mode.toString(8)}`, () => accessFusePath(fresh, path, accessMode));
    assert.ok(requests.length > 0);
    assert.ok(requests.every(request => request.operation === "headObject" || request.operation === "listObjectsV2"));
  }
}

const target = "/mode-0-wx";
for (const path of [target, "/dir-0", "/missing"]) {
  const requests = await observe(`chmod unsupported ${path}`, () => setattrFusePath(fs, path, { mode: 0o600 }), path === "/missing" ? "ENOENT" : "ENOTSUP");
  assert.ok(requests.every(request => request.operation === "headObject" || request.operation === "listObjectsV2"));
}
await inspect(target, binary, 0);
for (const accessMode of [0, 1, 2, 4]) await observe(`missing access=${accessMode}`, () => accessFusePath(fs, "/missing", accessMode), "ENOENT");
for (const mode of [-1, 0o10000, NaN]) {
  const requests = await observe(`invalid mode=${String(mode)}`, () => fs.create!(fs.root, new TextEncoder().encode("invalid"), { mode, flag: "w" }), "EINVAL");
  assert.equal(requests.length, 0);
}
await observe("appendFile mode0000 creation", () => writeFuseFile(fs, "/append", binary, { mode: 0, flag: "a" }));
await inspect("/append", binary, 0);
await observe("writeStream mode0000 exclusive creation", () => writeFuseFile(fs, "/stream", (async function* () { yield binary; })(), { mode: 0, flag: "wx" }));
await inspect("/stream", binary, 0);

const readOnly = createS3FuseFileSystem({ ...options, readOnly: true });
await observe("readonly R_OK", () => accessFusePath(readOnly, target, 4));
await observe("readonly W_OK", () => accessFusePath(readOnly, target, 2), "EROFS");
const readonlyWrite = await observe("readonly mode write", () => readOnly.create!(readOnly.root, new TextEncoder().encode(target.slice(1)), { mode: 0o600, flag: "w" }), "EROFS");
assert.equal(readonlyWrite.length, 0);

denied = "putObject";
await observe("W_OK succeeds despite denied PUT: not authorization proof", () => accessFusePath(fs, target, 2));
await observe("provider PUT denial", () => writeFuseFile(fs, target, replacement), "EACCES");
denied = "getObject";
await observe("R_OK succeeds despite denied GET: not authorization proof", () => accessFusePath(fs, target, 4));
await observe("provider GET denial", () => readFuseFile(fs, target, { maxBytes: 64 }), "EACCES");
denied = "headObject";
await observe("provider HEAD denial propagates through access", () => accessFusePath(fs, target, 4), "EACCES");
denied = undefined;
await inspect(target, binary, 0);

const retained = await resolveFusePath(fs, target);
for (const reason of [new Error("cancel"), new FsError("ENOENT"), new FsError("EACCES")]) {
  const signal = AbortSignal.abort(reason);
  for (const [name, action] of [
    ["read", () => readFuseFile(fs, target, { signal, maxBytes: 64 })],
    ["write", () => writeFuseFile(fs, target, replacement, { signal, mode: 0o600 })],
    ["mkdir", () => mkdirFusePath(fs, "/cancelled", { signal, mode: 0 })],
    ["stat", () => statFusePath(fs, target, { signal })],
    ["readdir", () => readFuseDirectory(fs, "/dir-0", { signal })],
    ["X_OK", () => accessFusePath(fs, target, 1, { signal })],
    ["R_OK", () => accessFusePath(fs, target, 4, { signal })],
    ["W_OK", () => accessFusePath(fs, target, 2, { signal })],
  ] as const) {
    const requests = await observe(`preaborted ${name} reason=${reason.message}`, async () => {
      await assert.rejects(action, error => error === reason);
    });
    assert.equal(requests.length, 0);
  }
  const requests = await observe(`OBSERVED preaborted unsupported chmod reason=${reason.message}`, () => fs.setattr!(retained.ino, { mode: 0o600 }, undefined, { signal }), "ENOTSUP");
  assert.equal(requests.length, 0);
}
await retained.forget();
for (const operation of ["getObject", "putObject"] as const) {
  activeController = new AbortController();
  abortDuring = operation;
  const signal = activeController.signal;
  await observe(`abort during ${operation} with ENOENT reason`, async () => {
    await assert.rejects(() => operation === "getObject"
      ? readFuseFile(fs, target, { signal, maxBytes: 64 })
      : writeFuseFile(fs, target, replacement, { signal, mode: 0 }), error => error === signal.reason);
  });
  abortDuring = undefined;
  await inspect(target, binary, 0);
}
await observe("final namespace", async () => {
  const entries = await readFuseDirectory(fs, "/");
  assert.equal(entries.length, 16);
  assert.ok(entries.every(entry => !["cancelled", "invalid", "missing"].includes(new TextDecoder().decode(entry.name))));
  return entries;
});
console.log(JSON.stringify({
  classification: "FUSE observations only; mocked transport, not live provider authorization",
  permissions: (await fs.getattr(fs.root)).permissions, observationCount: observations.length, observations,
}, (_key, value: unknown) => value instanceof Uint8Array ? [...value] : typeof value === "bigint" ? String(value) : value, 2));
