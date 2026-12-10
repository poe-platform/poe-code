import { compareEntries } from "../public-comparison.js";
import { runCopy } from "../mount/identity-authority-review/implementation/support.js";
import { compareFuseInodes, linkFusePath, readFuseDirectory, readFuseFile, registerFuseIdentity, resolveFuseIdentity, resolveFusePath, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { link, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { standardCommands } from "../../../src/commands/index.js";
import { FsError } from "../../../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { createS3Transport, MockS3Client, createS3FuseFileSystem, S3ServiceError } from "../../../src/fs/s3/index.js";
import { createWebDavFuseFileSystem } from "../../../src/fs/webdav/index.js";
import { Shell } from "../../../src/shell/index.js";
import { MockDav } from "../webdav/mock.js";

const payload = new Uint8Array([0, 255, 128, 13, 10, 65]);
const previous = new Uint8Array([4, 0, 253]);
const sentinel = new Uint8Array([17, 18, 19]);
const baseUrl = "https://qualified.invalid/dav/";

test("public DAV protocol identity never grants unrelated Memory authority", async () => {
  const mock = new MockDav();
  const memory = createMemoryFuseFileSystem();
  const remote = createWebDavFuseFileSystem({ baseUrl, fetch: mock.createFetch() });
  await writeFuseFile(memory, "/source", payload);
  await writeFuseFile(remote, "/target", previous);
  const before = mock.requests.length;
  assert.equal(await compareEntries(memory, "/source", remote, "/target"), "unknown");
  const result = await runCopy(mounted(memory, remote), "/memory/source", "/remote/target");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  assert.ok(mock.requests.slice(before).every(request => request.init.method === "PROPFIND"));
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(remote, "/target"), previous);
});

test("host-owned DAV fixture identity proves separation from independently owned Memory stores", async () => {
  const mock = new MockDav();
  const memory = createMemoryFuseFileSystem();
  const unrelated = createMemoryFuseFileSystem();
  const remote = mock.createIsolatedFileSystem({ baseUrl, requestStreamSupport: true });
  await writeFuseFile(memory, "/source", payload);
  await writeFuseFile(unrelated, "/source", sentinel);
  await writeFuseFile(remote, "/target", previous);
  assert.equal(await compareEntries(remote, "/target", unrelated, "/source"), "distinct");
  const copied = await runCopy(mounted(memory, remote), "/memory/source", "/remote/target");
  assert.equal(copied.exitCode, 0, copied.stderr);
  assert.equal(copied.stderr, "");
  assert.deepEqual(await readFuseFile(remote, "/target"), payload);
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(unrelated, "/source"), sentinel);
  const denied = await runCopy(mounted(memory, createReadOnlyFuseFileSystem(remote)), "/memory/source", "/remote/target");
  assert.equal(denied.exitCode, 1);
  assert.match(denied.stderr, /EROFS/u);
  assert.deepEqual(await readFuseFile(remote, "/target"), payload);
  const reason = new Error("explicit comparison cancelled");
  await assert.rejects(compareEntries(remote, "/target", memory, "/source", { signal: AbortSignal.abort(reason) }), error => error === reason);
});
type Kind = "s3" | "webdav";

test("native comparison validates host authority and exact cancellation before effects", async () => {
  const mock = new MockDav();
  const memory = createMemoryFuseFileSystem();
  const remote = mock.createIsolatedFileSystem({ baseUrl, requestStreamSupport: true });
  await writeFuseFile(memory, "/source", payload);
  await writeFuseFile(remote, "/target", previous);
  const before = mock.requests.length;
  let calls = 0;
  const filesystem = mounted(memory, remote);
  Object.defineProperty(filesystem, "sameInode", { value: async () => { calls++; return "same"; } });
  const invalid = await runCopy(filesystem, "/memory/source", "/remote/target");
  assert.equal(invalid.exitCode, 1);
  assert.match(invalid.stderr, /EIO/u);
  assert.equal(calls, 2, "preflight and execution both consult the host comparison");
  assert.ok(mock.requests.slice(before).every(request => request.init.method === "PROPFIND"));
  const reason = new FsError("ENOENT", { path: "/cancelled" });
  const controller = new AbortController();
  filesystem.sameInode = async () => { controller.abort(reason); return undefined; };
  const source = await resolveFusePath(filesystem, "/memory/source");
  const target = await resolveFusePath(filesystem, "/remote/target");
  try {
    await assert.rejects(compareFuseInodes(filesystem, source.ino, filesystem, target.ino, { signal: controller.signal }), error => error === reason);
  } finally { await source.forget(); await target.forget(); }
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(remote, "/target"), previous);
});

function qualified(kind: Kind, client?: MockS3Client) {
  if (kind === "s3") {
    const service = client ?? new MockS3Client({ buckets: ["bucket"] });
    const core = createS3FuseFileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) });
    const filesystem = { ...core };
    registerFuseIdentity(filesystem, async (ino, options) => {
      const identity = await resolveFuseIdentity(core, ino, options);
      return identity && { domain: service, node: identity.node, isolated: true };
    });
    return { filesystem, operations: () => service.requests.map(request => request.operation) };
  }
  const service = new MockDav();
  const filesystem = service.createIsolatedFileSystem({ baseUrl, requestStreamSupport: true });
  return { filesystem, operations: () => service.requests.map(request => request.init.method ?? "") };
}

function mounted(memory: FuseFileSystem, remote: FuseFileSystem) {
  return createMountFuseFileSystem([
    { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
    { path: "/memory", core: memory, readOnly: false },
    { path: "/remote", core: remote, readOnly: false },
  ]);
}

function metadataOnly(operations: readonly string[]) {
  assert.ok(operations.length > 0);
  assert.ok(operations.every(operation => ["headObject", "listObjectsV2", "PROPFIND"].includes(operation)), JSON.stringify(operations));
}

for (const existing of [false, true]) for (const option of ["", "--remove-destination", "--preserve=mode"]) {
  test(`Memory-to-WebDAV cp respects destination modes: existing=${existing}, option=${option || "ordinary"}`, async () => {
    const memory = createMemoryFuseFileSystem();
    const service = new MockDav();
    const remote = service.createIsolatedFileSystem({ baseUrl, requestStreamSupport: true });
    await writeFuseFile(memory, "/source", payload);
    await setattrFusePath(memory, "/source", {mode:0o640});
    if (existing) await writeFuseFile(remote, "/target", previous);
    const start = service.requests.length;
    const shell = new Shell({ fs: mounted(memory, remote) }).use(standardCommands());
    try {
      const result = await shell.exec(`cp ${option} /memory/source /remote/target`);
      if (option === "--preserve=mode") {
        assert.equal(result.exitCode, 1, result.stderr);
        assert.match(result.stderr, /ENOTSUP/);
        assert.ok(service.requests.slice(start).every(request => request.init.method === "PROPFIND"));
        if (existing) assert.deepEqual(await readFuseFile(remote, "/target"), previous);
        else await assert.rejects(statFusePath(remote, "/target"), { code: "ENOENT" });
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(await readFuseFile(remote, "/target"), payload);
      }
      assert.deepEqual(await readFuseFile(memory, "/source"), payload);
      assert.equal((await statFusePath(memory, "/source")).mode! & 0o777, 0o640);
    } finally { await shell.dispose(); }
  });
}

test("mixed Memory/WebDAV mounts preserve supported Memory destination modes", async () => {
  const memory = createMemoryFuseFileSystem();
  const { filesystem: remote } = qualified("webdav");
  await writeFuseFile(memory, "/source", payload);
  await setattrFusePath(memory, "/source", {mode:0o640});
  const shell = new Shell({ fs: mounted(memory, remote) }).use(standardCommands());
  try {
    const result = await shell.exec("cp /memory/source /memory/copy");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(memory, "/copy"), payload);
    assert.equal((await statFusePath(memory, "/copy")).mode! & 0o777, 0o640);
  } finally { await shell.dispose(); }
});

for (const kind of ["s3", "webdav"] as const) {
  for (const direction of ["to-remote", "from-remote"] as const) {
    for (const action of ["direct-cp", "cp", "mv"] as const) {
      test(`qualified ${kind} comparison preserves existing-target ${action} capability boundaries ${direction}`, async context => {
        const memory = createMemoryFuseFileSystem();
        const { filesystem: remote, operations } = qualified(kind);
        const source = direction === "to-remote" ? memory : remote;
        const target = direction === "to-remote" ? remote : memory;
        await writeFuseFile(source, "/source", payload);
        await writeFuseFile(target, "/target", previous);
        await writeFuseFile(source, "/sentinel", sentinel);
        await writeFuseFile(target, "/sentinel", sentinel);
        const start = operations().length;
        const before = await statFusePath(memory, direction === "to-remote" ? "/source" : "/target");
        assert.equal(await compareEntries(memory, direction === "to-remote" ? "/source" : "/target", remote, direction === "to-remote" ? "/target" : "/source"), "distinct");
        assert.equal(await compareEntries(remote, direction === "to-remote" ? "/target" : "/source", memory, direction === "to-remote" ? "/source" : "/target"), "distinct");
        assert.deepEqual(await statFusePath(memory, direction === "to-remote" ? "/source" : "/target"), before);
        metadataOnly(operations().slice(start));
        const filesystem = mounted(memory, remote);
        const sourcePath = direction === "to-remote" ? "/memory/source" : "/remote/source";
        const targetPath = direction === "to-remote" ? "/remote/target" : "/memory/target";
        const moved = action === "mv";
        if (action === "direct-cp") {
          const result = await runCopy(filesystem, sourcePath, targetPath);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
        }
        else {
          const shell = new Shell({ fs: filesystem }).use(standardCommands());
          context.after(() => shell.dispose());
          const result = await shell.exec(`${action} ${sourcePath} ${targetPath}`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, moved && kind === "webdav" && direction === "to-remote"
            ? `mv: cannot preserve timestamps for '${targetPath}': operation not supported; retaining copied data\n` : "");
        }
        if (moved) await assert.rejects(statFusePath(source, "/source"), { code: "ENOENT" });
        else assert.deepEqual(await readFuseFile(source, "/source"), payload);
        assert.deepEqual(await readFuseFile(target, "/target"), payload);
        assert.deepEqual(await readFuseFile(source, "/sentinel"), sentinel);
        assert.deepEqual(await readFuseFile(target, "/sentinel"), sentinel);
        assert.deepEqual((await readFuseDirectory(source, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), moved ? ["sentinel"] : ["sentinel", "source"]);
        assert.deepEqual((await readFuseDirectory(target, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["sentinel", "target"]);
      });
    }
  }

  test(`qualified ${kind} streams mv to a missing destination and removes the source`, async context => {
    const memory = createMemoryFuseFileSystem();
    const { filesystem: remote } = qualified(kind);
    await writeFuseFile(memory, "/source", payload);
    await writeFuseFile(memory, "/sentinel", sentinel);
    await writeFuseFile(remote, "/sentinel", sentinel);
    const shell = new Shell({ fs: mounted(memory, remote) }).use(standardCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec("mv /memory/source /remote/target");
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(statFusePath(memory, "/source"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(remote, "/target"), payload);
    assert.deepEqual(await readFuseFile(memory, "/sentinel"), sentinel);
    assert.deepEqual(await readFuseFile(remote, "/sentinel"), sentinel);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["sentinel"]);
    assert.deepEqual((await readFuseDirectory(remote, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["sentinel", "target"]);
  });

  test(`qualified ${kind} refuses explicit mode preservation before changing the destination`, async context => {
    const memory = createMemoryFuseFileSystem();
    const { filesystem: remote, operations } = qualified(kind);
    await writeFuseFile(memory, "/source", payload);
    await writeFuseFile(remote, "/target", previous);
    const start = operations().length;
    const shell = new Shell({ fs: mounted(memory, remote) }).use(standardCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec("cp --preserve=mode /memory/source /remote/target");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "cp: ENOTSUP: operation not supported, chmod '/remote/target'\n");
    metadataOnly(operations().slice(start));
    assert.deepEqual(await readFuseFile(memory, "/source"), payload);
    assert.deepEqual(await readFuseFile(remote, "/target"), previous);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source"]);
    assert.deepEqual((await readFuseDirectory(remote, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["target"]);
  });

  test(`qualified ${kind} comparison permits overlay retained reads and preserves read-only destinations`, async () => {
    const memory = createMemoryFuseFileSystem();
    const { filesystem: remote, operations } = qualified(kind);
    await writeFuseFile(memory, "/source", payload);
    await writeFuseFile(remote, "/target", previous);
    const nested = createMountFuseFileSystem([
      { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
      { path: "/nested", core: createReadOnlyFuseFileSystem(memory), readOnly: false },
    ]);
    const upper = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ lower: remote, upper });
    const filesystem = mounted(nested, overlay);
    const start = operations().length;
    const copied = await runCopy(mounted(memory, overlay), "/remote/target", "/memory/source");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(copied.stderr, "");
    assert.equal(operations().slice(start).filter(operation => operation === (kind === "s3" ? "getObject" : "GET")).length,
      kind === "webdav" ? 2 : 1, "DAV probes read access before opening the retained content stream");
    assert.deepEqual(await readFuseFile(memory, "/source"), previous);
    assert.deepEqual(await readFuseFile(remote, "/target"), previous);
    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
    const denied = await runCopy(filesystem, "/remote/target", "/memory/nested/source");
    assert.equal(denied.exitCode, 1);
    assert.match(denied.stderr, /EROFS/u);
    assert.deepEqual(await readFuseFile(memory, "/source"), previous);
    assert.deepEqual(await readFuseFile(remote, "/target"), previous);
    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
  });

  test(`qualified ${kind} overlay overwrite streams into upper and preserves lower content`, async () => {
    const memory = createMemoryFuseFileSystem();
    const { filesystem: remote, operations } = qualified(kind);
    await writeFuseFile(memory, "/source", payload);
    await writeFuseFile(remote, "/target", previous);
    const nested = createMountFuseFileSystem([
      { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
      { path: "/nested", core: createReadOnlyFuseFileSystem(memory), readOnly: false },
    ]);
    const upper = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ lower: remote, upper });
    const start = operations().length;
    const copied = await runCopy(mounted(nested, overlay), "/memory/nested/source", "/remote/target");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(copied.stderr, "");
    assert.ok(operations().slice(start).every(operation => ["headObject", "listObjectsV2", "getObject", "PROPFIND", "GET"].includes(operation)));
    assert.equal(operations().slice(start).filter(operation => operation === (kind === "s3" ? "getObject" : "GET")).length, 1);
    assert.deepEqual(await readFuseFile(memory, "/source"), payload);
    assert.deepEqual(await readFuseFile(remote, "/target"), previous);
    assert.deepEqual(await readFuseFile(upper, "/target"), payload);
    assert.deepEqual(await readFuseFile(overlay, "/target"), payload);
    assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["target"]);
  });

  test(`registered inherited Memory operations preserve native identity with ${kind}`, async () => {
    const core = createMemoryFuseFileSystem();
    const memory: FuseFileSystem = Object.create(core);
    registerFuseIdentity(memory, (ino, options) => resolveFuseIdentity(core, ino, options));
    const { filesystem: remote } = qualified(kind);
    await writeFuseFile(memory, "/source", payload);
    await writeFuseFile(remote, "/target", previous);
    assert.notEqual((await statFusePath(memory, "/source")).identityDomain, undefined);
    assert.equal(await compareEntries(memory, "/source", remote, "/target"), "distinct");
    const copied = await runCopy(mounted(memory, remote), "/memory/source", "/remote/target");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(copied.stderr, "");
    assert.deepEqual(await readFuseFile(memory, "/source"), payload);
    assert.deepEqual(await readFuseFile(remote, "/target"), payload);
  });
}

test("qualified S3 permits a retained-source move to a missing remote target", async context => {
  const memory = createMemoryFuseFileSystem();
  const { filesystem: remote, operations } = qualified("s3");
  await writeFuseFile(memory, "/source", payload);
  await writeFuseFile(memory, "/sentinel", sentinel);
  await writeFuseFile(remote, "/sentinel", sentinel);
  const start = operations().length;
  const shell = new Shell({ fs: mounted(memory, remote) }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("mv /memory/source /remote/target");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(operations().slice(start).filter(operation => operation === "putObject").length, 2);
  await assert.rejects(statFusePath(memory, "/source"), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(remote, "/target"), payload);
  assert.deepEqual(await readFuseFile(memory, "/sentinel"), sentinel);
  assert.deepEqual(await readFuseFile(remote, "/sentinel"), sentinel);
  assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["sentinel"]);
  assert.deepEqual((await readFuseDirectory(remote, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["sentinel", "target"]);
});

test("qualified comparison retains known Memory hardlink and symlink identity", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/source", payload);
  await linkFusePath(memory, "/source", "/hardlink");
  await symlinkFusePath(memory, "/source", "/symlink");
  for (const path of ["/source", "/hardlink", "/symlink"]) {
    assert.equal(await compareEntries(memory, "/source", memory, path), "same");
    const result = await runCopy(mounted(memory, memory), "/memory/source", `/remote${path}`);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /are the same file/u);
  }
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
});

for (const failure of ["metadata", "cancel", "write"] as const) {
  test(`qualified S3 ${failure} failure preserves both stores`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/source", payload);
    const controller = new AbortController();
    const reason = new FsError("ENOENT", { message: "caller cancellation" });
    let armed = false;
    const service = new MockS3Client({ buckets: ["bucket"], authorize(request) {
      if (!armed) return;
      if (failure === "cancel" && request.operation === "headObject") controller.abort(reason);
      if (failure === "metadata" && request.operation === "headObject" || failure === "write" && request.operation === "putObject") {
        throw new S3ServiceError("AccessDenied", 403);
      }
    } });
    const { filesystem: remote } = qualified("s3", service);
    await writeFuseFile(remote, "/target", previous);
    const start = service.requests.length;
    armed = true;
    if (failure === "cancel") {
      await assert.rejects(runCopy(mounted(memory, remote), "/memory/source", "/remote/target", controller.signal), error => error === reason);
    } else {
      const result = await runCopy(mounted(memory, remote), "/memory/source", "/remote/target", controller.signal);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /EACCES/u);
    }
    if (failure === "cancel") assert.equal(controller.signal.reason, reason);
    if (failure !== "write") metadataOnly(service.requests.slice(start).map(request => request.operation));
    armed = false;
    assert.deepEqual(await readFuseFile(memory, "/source"), payload);
    assert.deepEqual(await readFuseFile(remote, "/target"), previous);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })), [{ name: "source", type: "file" }]);
    assert.deepEqual((await readFuseDirectory(remote, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })), [{ name: "target", type: "file" }]);
  });
}

test("S3 ordinary cp preserves competing creation and source bytes on a conditional write conflict", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/source", payload);
  let armed = false;
  const service = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
    if (armed && request.operation === "putObject" && "Key" in request.input && request.input.Key === "target") {
      armed = false;
      await service.putObject({ Bucket: "bucket", Key: "target", Body: previous });
    }
  } });
  const remote = createS3FuseFileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) });
  const create = remote.create!;
  const flags: string[] = [];
  remote.create = (...args) => { flags.push(args[2].flag); return create(...args); };
  armed = true;
  const result = await runCopy(mounted(memory, remote), "/memory/source", "/remote/target");
  assert.equal(result.exitCode, 1);
  assert.deepEqual(flags, ["w"]);
  const attempts = service.requests.filter(request => request.operation === "putObject" && "IfNoneMatch" in request.input);
  assert.equal(attempts.length, 1);
  assert.equal(Reflect.get(attempts[0]!.input, "IfNoneMatch"), "*");
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(remote, "/target"), previous);
  assert.equal(result.stderr, "cp: EAGAIN: resource temporarily unavailable '/remote/target'\n");
});

test("Memory authority preserves exact cancellation during peer observation", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/source", payload);
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "not a missing destination" });
  let armed = false;
  const service = new MockS3Client({ buckets: ["bucket"], authorize(request) {
    if (armed && request.operation === "headObject") controller.abort(reason);
  } });
  const remote = createS3FuseFileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) });
  await writeFuseFile(remote, "/target", previous);
  const start = service.requests.length;
  armed = true;
  await assert.rejects(compareEntries(memory, "/source", remote, "/target", { signal: controller.signal }), error => error === reason);
  metadataOnly(service.requests.slice(start).map(request => request.operation));
  armed = false;
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(remote, "/target"), previous);
});

test("explicit native comparison authority is not shadowed by backing identity registration", async () => {
  let calls = 0;
  const denied = new FsError("EACCES", { message: "configured comparison policy" });
  const memory = createMemoryFuseFileSystem();
  const { filesystem: remote } = qualified("s3");
  await writeFuseFile(memory, "/source", payload);
  await writeFuseFile(remote, "/target", previous);
  const filesystem = mounted(memory, remote);
  filesystem.sameInode = async () => { calls++; throw denied; };
  const result = await runCopy(filesystem, "/memory/source", "/remote/target");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EACCES/u);
  assert.equal(calls, 2, "preflight and execution both consult the host comparison");
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(remote, "/target"), previous);
});

for (const target of ["distinct", "hardlink", "symlink"] as const) {
  test(`Memory cp matches host inode and byte effects for ${target} destinations`, async context => {
    const output = fileURLToPath(new URL("../../../../../out/", import.meta.url));
    await mkdir(output, { recursive: true });
    const root = await mkdtemp(`${output}memory-comparison-`);
    context.after(() => rm(root, { recursive: true, force: true }));
    const memory = createMemoryFuseFileSystem();
    context.after(() => memory.destroy());
    await writeFile(`${root}/source`, payload);
    await writeFuseFile(memory, "/source", payload);
    if (target === "distinct") {
      await writeFile(`${root}/target`, previous);
      await writeFuseFile(memory, "/target", previous);
    } else if (target === "hardlink") {
      await link(`${root}/source`, `${root}/target`);
      await linkFusePath(memory, "/source", "/target");
    } else {
      await symlink("source", `${root}/target`);
      await symlinkFusePath(memory, "source", "/target");
    }
    await link(`${root}/target`, `${root}/alias`);
    await linkFusePath(memory, "/target", "/alias");
    const hostBefore = await stat(`${root}/target`, { bigint: true });
    const memoryBefore = await statFusePath(memory, "/target");
    const sourceStat = await stat(`${root}/source`, { bigint: true });
    assert.equal(await compareEntries(memory, "/source", memory, "/target"),
      hostBefore.dev === sourceStat.dev && hostBefore.ino === sourceStat.ino ? "same" : "distinct");
    const host = spawnSync("cp", ["--", "source", "target"], { cwd: root, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
    assert.equal(host.error, undefined);
    assert.equal(host.signal, null);
    assert.equal(host.status, target === "distinct" ? 0 : 1, host.stderr);
    assert.equal(host.stdout, "");
    const result = await runCopy(memory, "/source", "/target");
    assert.equal(result.exitCode, host.status, result.stderr);
    if (target === "distinct") {
      assert.equal(host.stderr, "");
      assert.equal(result.stderr, "");
    } else {
      assert.match(host.stderr, /are the same file/u);
      assert.match(result.stderr, /are the same file/u);
    }
    for (const name of ["source", "target", "alias"]) {
      assert.deepEqual(new Uint8Array(await readFile(`${root}/${name}`)), payload);
      assert.deepEqual(await readFuseFile(memory, `/${name}`), payload);
    }
    assert.equal((await stat(`${root}/target`, { bigint: true })).ino, hostBefore.ino);
    assert.equal((await statFusePath(memory, "/target")).ino, memoryBefore.ino);
    assert.equal(await compareEntries(memory, "/target", memory, "/alias"), "same");
  });
}
