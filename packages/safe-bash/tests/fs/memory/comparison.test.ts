import { compareEntries } from "../public-comparison.js";
import { linkFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { standardCommands } from "../../../src/commands/index.js";
import { FsError } from "../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";

import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { createS3Transport,MockS3Client,createS3FuseFileSystem,S3ServiceError } from "../../../src/fs/s3/index.js";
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
  await assert.rejects(mounted(memory, remote).copyFile("/memory/source", "/remote/target"), { code: "ENOTSUP" });
  assert.ok(mock.requests.slice(before).every(request => request.init.method === "PROPFIND"));
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(remote, "/target"), previous);
});

test("explicit DAV fixture comparison grants only its configured independent Memory store", async () => {
  const mock = new MockDav();
  const memory = createMemoryFuseFileSystem();
  const unrelated = createMemoryFuseFileSystem();
  const remote = createWebDavFuseFileSystem({ baseUrl, fetch: mock.createFetch(), requestStreamSupport: true, compareEntry: mock.compareDisjointMemory(memory) });
  await writeFuseFile(memory, "/source", payload);
  await writeFuseFile(unrelated, "/source", sentinel);
  await writeFuseFile(remote, "/target", previous);
  assert.equal(await compareEntries(remote, "/target", unrelated, "/source"), "unknown");
  await mounted(memory, remote).copyFile("/memory/source", "/remote/target");
  assert.deepEqual(await readFuseFile(remote, "/target"), payload);
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(unrelated, "/source"), sentinel);
  await assert.rejects(mounted(memory, createReadOnlyFuseFileSystem(remote)).copyFile("/memory/source", "/remote/target"), { code: "EROFS" });
  const reason = new Error("explicit comparison cancelled");
  await assert.rejects(compareEntries(remote, "/target", memory, "/source", { signal: AbortSignal.abort(reason) }), error => error === reason);
});
type Kind = "s3" | "webdav";

test("explicit DAV grant preserves conflicting authority and exact cancellation before effects", async () => {
  const mock = new MockDav();
  const memory = createMemoryFuseFileSystem();
  const remote = createWebDavFuseFileSystem({ baseUrl, fetch: mock.createFetch(), requestStreamSupport: true, compareEntry: mock.compareDisjointMemory(memory) });
  await writeFuseFile(memory, "/source", payload);
  await writeFuseFile(remote, "/target", previous);
  const before = mock.requests.length;
  let calls = 0;
  memory.compareEntry = async () => { calls++; return "same"; };
  await assert.rejects(mounted(memory, remote).copyFile("/memory/source", "/remote/target"), { code: "EIO" });
  assert.equal(calls, 1);
  assert.ok(mock.requests.slice(before).every(request => request.init.method === "PROPFIND"));
  const reason = new FsError("ENOENT", { path: "/cancelled" });
  const controller = new AbortController();
  memory.compareEntry = async () => { controller.abort(reason); return "unknown"; };
  await assert.rejects(mounted(memory, remote).copyFile("/memory/source", "/remote/target", { signal: controller.signal }), error => error === reason);
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(remote, "/target"), previous);
});

function qualified(kind: Kind, memory?: ReturnType<typeof createMemoryFuseFileSystem>) {
  if (kind === "s3") {
    const service = new MockS3Client({ buckets: ["bucket"] });
    const filesystem = createS3FuseFileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) });
    return { filesystem, operations: () => service.requests.map(request => request.operation) };
  }
  const service = new MockDav();
  const filesystem = createWebDavFuseFileSystem({ baseUrl, fetch: service.createFetch(), requestStreamSupport: true,
    ...(memory ? { compareEntry: service.compareDisjointMemory(memory) } : {}) });
  return { filesystem, operations: () => service.requests.map(request => request.init.method ?? "") };
}

function mounted(memory: FuseFileSystem, remote: FuseFileSystem) {
  return createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/memory",core:memory,readOnly:false},{path:"/remote",core:remote,readOnly:false}]);
}

function metadataOnly(operations: readonly string[]) {
  assert.ok(operations.length > 0);
  assert.ok(operations.every(operation => ["headObject", "listObjectsV2", "PROPFIND"].includes(operation)), JSON.stringify(operations));
}

for (const existing of [false, true]) for (const option of ["", "--remove-destination", "--preserve=mode"]) {
  test(`Memory-to-WebDAV cp respects destination modes: existing=${existing}, option=${option || "ordinary"}`, async () => {
    const memory = createMemoryFuseFileSystem();
    const service = new MockDav();
    const remote = createWebDavFuseFileSystem({ baseUrl, fetch: service.createFetch(), requestStreamSupport: true,
      compareEntry: service.compareDisjointMemory(memory) });
    await writeFuseFile(memory, "/source", payload);
    await setattrFusePath(memory, "/source", {mode:0o640});
    if (existing) await writeFuseFile(remote, "/target", previous);
    const start = service.requests.length;
    const shell = new Shell({ fs: (mounted(memory, remote)) }).use(standardCommands());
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
  const { filesystem: remote } = qualified("webdav", memory);
  await writeFuseFile(memory, "/source", payload);
  await setattrFusePath(memory, "/source", {mode:0o640});
  const shell = new Shell({ fs: (mounted(memory, remote)) }).use(standardCommands());
  try {
    const result = await shell.exec("cp /memory/source /memory/copy");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(memory, "/copy"), payload);
    assert.equal((await statFusePath(memory, "/copy")).mode! & 0o777, 0o640);
  } finally { await shell.dispose(); }
});

for (const kind of ["s3", "webdav"] as const) {
  for (const direction of ["to-remote", "from-remote"] as const) {
    for (const action of ["copyFile", "cp", "mv"] as const) {
      test(`qualified ${kind} comparison preserves existing-target ${action} capability boundaries ${direction}`, async context => {
        const memory = createMemoryFuseFileSystem();
        const { filesystem: remote, operations } = qualified(kind, memory);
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
        if (action === "copyFile") await filesystem.copyFile(sourcePath, targetPath);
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
        assert.deepEqual((await readFuseDirectory(source, "/")).map(entry => entry.name), moved ? ["sentinel"] : ["sentinel", "source"]);
        assert.deepEqual((await readFuseDirectory(target, "/")).map(entry => entry.name), ["sentinel", "target"]);
      });
    }
  }

  test(`qualified ${kind} streams mv to a missing destination and removes the source`, async context => {
    const memory = createMemoryFuseFileSystem();
    const { filesystem: remote } = qualified(kind, memory);
    await writeFuseFile(memory, "/source", payload);
    await writeFuseFile(memory, "/sentinel", sentinel);
    await writeFuseFile(remote, "/sentinel", sentinel);
    const shell = new Shell({ fs: (mounted(memory, remote)) }).use(standardCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec("mv /memory/source /remote/target");
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(statFusePath(memory, "/source"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(remote, "/target"), payload);
    assert.deepEqual(await readFuseFile(memory, "/sentinel"), sentinel);
    assert.deepEqual(await readFuseFile(remote, "/sentinel"), sentinel);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => entry.name), ["sentinel"]);
    assert.deepEqual((await readFuseDirectory(remote, "/")).map(entry => entry.name), ["sentinel", "target"]);
  });

  test(`qualified ${kind} refuses explicit mode preservation before changing the destination`, async context => {
    const memory = createMemoryFuseFileSystem();
    const { filesystem: remote, operations } = qualified(kind, memory);
    await writeFuseFile(memory, "/source", payload);
    await writeFuseFile(remote, "/target", previous);
    const start = operations().length;
    const shell = new Shell({ fs: (mounted(memory, remote)) }).use(standardCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec("cp --preserve=mode /memory/source /remote/target");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "cp: ENOTSUP: operation not supported, chmod '/remote/target'\n");
    metadataOnly(operations().slice(start));
    assert.deepEqual(await readFuseFile(memory, "/source"), payload);
    assert.deepEqual(await readFuseFile(remote, "/target"), previous);
    assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => entry.name), ["source"]);
    assert.deepEqual((await readFuseDirectory(remote, "/")).map(entry => entry.name), ["target"]);
  });

  test(`qualified ${kind} comparison cannot grant unsupported overlay retained reads`, async () => {
    const memory = createMemoryFuseFileSystem();
    const { filesystem: remote, operations } = qualified(kind, memory);
    await writeFuseFile(memory, "/source", payload);
    await writeFuseFile(remote, "/target", previous);
    const nested = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/nested",core:createReadOnlyFuseFileSystem(memory),readOnly:false}]);
    const upper = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ lower: remote, upper });
    const filesystem = mounted(nested, overlay);
    const start = operations().length;
    await assert.rejects(mounted(memory, overlay).copyFile("/remote/target", "/memory/source"), { code: "ENOTSUP" });
    metadataOnly(operations().slice(start));
    assert.deepEqual(await readFuseFile(memory, "/source"), payload);
    assert.deepEqual(await readFuseFile(remote, "/target"), previous);
    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
    await assert.rejects(filesystem.copyFile("/remote/target", "/memory/nested/source"), { code: "EROFS" });
    assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  });

  test(`qualified ${kind} overlay overwrite does not read unsupported lower content`, async () => {
    const memory = createMemoryFuseFileSystem();
    const { filesystem: remote, operations } = qualified(kind, memory);
    await writeFuseFile(memory, "/source", payload);
    await writeFuseFile(remote, "/target", previous);
    const nested = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/nested",core:createReadOnlyFuseFileSystem(memory),readOnly:false}]);
    const upper = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ lower: remote, upper });
    const start = operations().length;
    await mounted(nested, overlay).copyFile("/memory/nested/source", "/remote/target");
    metadataOnly(operations().slice(start));
    assert.deepEqual(await readFuseFile(memory, "/source"), payload);
    assert.deepEqual(await readFuseFile(remote, "/target"), previous);
    assert.deepEqual(await readFuseFile(upper, "/target"), payload);
    assert.deepEqual(await readFuseFile(overlay, "/target"), payload);
    assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => entry.name), ["target"]);
  });



  test(`unchanged inherited Memory operation mapping remains qualified with ${kind}`, async () => {
    class InheritedMemory extends createMemoryFuseFileSystem {}
    const memory = new InheritedMemory();
    const { filesystem: remote } = qualified(kind, memory);
    await writeFuseFile(memory, "/source", payload);
    await writeFuseFile(remote, "/target", previous);
    assert.notEqual((await statFusePath(memory, "/source")).identityScope, undefined);
    assert.equal(await memory.compareEntry("/source", remote, "/target"), "distinct");
    await mounted(memory, remote).copyFile("/memory/source", "/remote/target");
    assert.deepEqual(await readFuseFile(memory, "/source"), payload);
    assert.deepEqual(await readFuseFile(remote, "/target"), payload);
  });


}

test("qualified S3 permits a retained-source move to a missing remote target", async context => {
  const memory = createMemoryFuseFileSystem();
  const { filesystem: remote, operations } = qualified("s3", memory);
  await writeFuseFile(memory, "/source", payload);
  await writeFuseFile(memory, "/sentinel", sentinel);
  await writeFuseFile(remote, "/sentinel", sentinel);
  const start = operations().length;
  const shell = new Shell({ fs: (mounted(memory, remote)) }).use(standardCommands());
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
  assert.deepEqual((await readFuseDirectory(memory, "/")).map(entry => entry.name), ["sentinel"]);
  assert.deepEqual((await readFuseDirectory(remote, "/")).map(entry => entry.name), ["sentinel", "target"]);
});

test("qualified comparison retains known Memory hardlink and symlink identity", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/source", payload);
  await linkFusePath(memory, "/source", "/hardlink");
  await symlinkFusePath(memory, "/source", "/symlink");
  for (const path of ["/source", "/hardlink", "/symlink"]) {
    assert.equal(await compareEntries(memory, "/source", memory, path), "same");
    await assert.rejects(mounted(memory, memory).copyFile("/memory/source", `/remote${path}`), { code: "EINVAL" });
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
    const remote = createS3FuseFileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) });
    await writeFuseFile(remote, "/target", previous);
    const start = service.requests.length;
    armed = true;
    await assert.rejects(mounted(memory, remote).copyFile("/memory/source", "/remote/target", { signal: controller.signal }),
      { code: failure === "cancel" ? "ECANCELED" : "EACCES", path: "/memory/source", dest: "/remote/target" });
    if (failure === "cancel") assert.equal(controller.signal.reason, reason);
    if (failure !== "write") metadataOnly(service.requests.slice(start).map(request => request.operation));
    armed = false;
    assert.deepEqual(await readFuseFile(memory, "/source"), payload);
    assert.deepEqual(await readFuseFile(remote, "/target"), previous);
    assert.deepEqual(await readFuseDirectory(memory, "/"), [{ name: "source", type: "file" }]);
    assert.deepEqual(await readFuseDirectory(remote, "/"), [{ name: "target", type: "file" }]);
  });
}

test("qualified S3 missing destination race keeps exclusive creation and source bytes", async () => {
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
  armed = true;
  await assert.rejects(mounted(memory, remote).copyFile("/memory/source", "/remote/target"), { code: "EEXIST" });
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(remote, "/target"), previous);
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

test("explicit Memory comparison authority is not shadowed by constructor registration", async () => {
  let calls = 0;
  const denied = new FsError("EACCES", { message: "configured comparison policy" });
  class NegotiatedMemory extends createMemoryFuseFileSystem {
    override async compareEntry(): Promise<never> { calls++; throw denied; }
  }
  const memory = new NegotiatedMemory();
  const { filesystem: remote } = qualified("s3");
  await writeFuseFile(memory, "/source", payload);
  await writeFuseFile(remote, "/target", previous);
  await assert.rejects(mounted(memory, remote).copyFile("/memory/source", "/remote/target"), { code: "EACCES" });
  assert.equal(calls, 1);
  assert.deepEqual(await readFuseFile(memory, "/source"), payload);
  assert.deepEqual(await readFuseFile(remote, "/target"), previous);
});
