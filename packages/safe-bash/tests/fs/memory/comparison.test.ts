import assert from "node:assert/strict";
import test from "node:test";
import { standardCommands } from "../../../src/commands/index.js";
import { FsError } from "../../../src/contracts/errors.js";
import type { FileSystem } from "@poe-code/safe-fs/runtime-core";
import { MemoryFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFileSystem } from "../../../src/fs/mount/index.js";

import { createOverlayFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFileSystem } from "../../../src/fs/readonly/index.js";
import { createS3Transport,MockS3Client,S3FileSystem,S3ServiceError } from "../../../src/fs/s3/index.js";
import { WebDavFileSystem } from "../../../src/fs/webdav/index.js";
import { Shell } from "../../../src/shell/index.js";
import { MockDav } from "../webdav/mock.js";

const payload = new Uint8Array([0, 255, 128, 13, 10, 65]);
const previous = new Uint8Array([4, 0, 253]);
const sentinel = new Uint8Array([17, 18, 19]);
const baseUrl = "https://qualified.invalid/dav/";

test("public DAV protocol identity never grants unrelated Memory authority", async () => {
  const mock = new MockDav();
  const memory = new MemoryFileSystem();
  const remote = new WebDavFileSystem({ baseUrl, fetch: mock.createFetch() });
  await memory.writeFile("/source", payload);
  await remote.writeFile("/target", previous);
  const before = mock.requests.length;
  assert.equal(await memory.compareEntry("/source", remote, "/target"), "unknown");
  await assert.rejects(mounted(memory, remote).copyFile("/memory/source", "/remote/target"), { code: "ENOTSUP" });
  assert.ok(mock.requests.slice(before).every(request => request.init.method === "PROPFIND"));
  assert.deepEqual(await memory.readFile("/source"), payload);
  assert.deepEqual(await remote.readFile("/target"), previous);
});

test("explicit DAV fixture comparison grants only its configured independent Memory store", async () => {
  const mock = new MockDav();
  const memory = new MemoryFileSystem();
  const unrelated = new MemoryFileSystem();
  const remote = new WebDavFileSystem({ baseUrl, fetch: mock.createFetch(), requestStreamSupport: true, compareEntry: mock.compareDisjointMemory(memory) });
  await memory.writeFile("/source", payload);
  await unrelated.writeFile("/source", sentinel);
  await remote.writeFile("/target", previous);
  assert.equal(await remote.compareEntry("/target", unrelated, "/source"), "unknown");
  await mounted(memory, remote).copyFile("/memory/source", "/remote/target");
  assert.deepEqual(await remote.readFile("/target"), payload);
  assert.deepEqual(await memory.readFile("/source"), payload);
  assert.deepEqual(await unrelated.readFile("/source"), sentinel);
  await assert.rejects(mounted(memory, createReadOnlyFileSystem(remote)).copyFile("/memory/source", "/remote/target"), { code: "EROFS" });
  const reason = new Error("explicit comparison cancelled");
  await assert.rejects(remote.compareEntry("/target", memory, "/source", { signal: AbortSignal.abort(reason) }), error => error === reason);
});
type Kind = "s3" | "webdav";

test("explicit DAV grant preserves conflicting authority and exact cancellation before effects", async () => {
  const mock = new MockDav();
  const memory = new MemoryFileSystem();
  const remote = new WebDavFileSystem({ baseUrl, fetch: mock.createFetch(), requestStreamSupport: true, compareEntry: mock.compareDisjointMemory(memory) });
  await memory.writeFile("/source", payload);
  await remote.writeFile("/target", previous);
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
  assert.deepEqual(await memory.readFile("/source"), payload);
  assert.deepEqual(await remote.readFile("/target"), previous);
});

function qualified(kind: Kind, memory?: MemoryFileSystem) {
  if (kind === "s3") {
    const service = new MockS3Client({ buckets: ["bucket"] });
    const filesystem = new S3FileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) });
    return { filesystem, operations: () => service.requests.map(request => request.operation) };
  }
  const service = new MockDav();
  const filesystem = new WebDavFileSystem({ baseUrl, fetch: service.createFetch(), requestStreamSupport: true,
    ...(memory ? { compareEntry: service.compareDisjointMemory(memory) } : {}) });
  return { filesystem, operations: () => service.requests.map(request => request.init.method ?? "") };
}

function mounted(memory: FileSystem, remote: FileSystem) {
  return createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/memory": memory, "/remote": remote } });
}

function metadataOnly(operations: readonly string[]) {
  assert.ok(operations.length > 0);
  assert.ok(operations.every(operation => ["headObject", "listObjectsV2", "PROPFIND"].includes(operation)), JSON.stringify(operations));
}

for (const existing of [false, true]) for (const option of ["", "--remove-destination", "--preserve=mode"]) {
  test(`Memory-to-WebDAV cp respects destination modes: existing=${existing}, option=${option || "ordinary"}`, async () => {
    const memory = new MemoryFileSystem();
    const service = new MockDav();
    const remote = new WebDavFileSystem({ baseUrl, fetch: service.createFetch(), requestStreamSupport: true,
      compareEntry: service.compareDisjointMemory(memory) });
    await memory.writeFile("/source", payload);
    await memory.chmod("/source", 0o640);
    if (existing) await remote.writeFile("/target", previous);
    const start = service.requests.length;
    const shell = new Shell({ fs: (mounted(memory, remote)).fuse! }).use(standardCommands());
    try {
      const result = await shell.exec(`cp ${option} /memory/source /remote/target`);
      if (option === "--preserve=mode") {
        assert.equal(result.exitCode, 1, result.stderr);
        assert.match(result.stderr, /ENOTSUP/);
        assert.ok(service.requests.slice(start).every(request => request.init.method === "PROPFIND"));
        if (existing) assert.deepEqual(await remote.readFile("/target"), previous);
        else await assert.rejects(remote.stat("/target"), { code: "ENOENT" });
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(await remote.readFile("/target"), payload);
      }
      assert.deepEqual(await memory.readFile("/source"), payload);
      assert.equal((await memory.stat("/source")).mode & 0o777, 0o640);
    } finally { await shell.dispose(); }
  });
}

test("mixed Memory/WebDAV mounts preserve supported Memory destination modes", async () => {
  const memory = new MemoryFileSystem();
  const { filesystem: remote } = qualified("webdav", memory);
  await memory.writeFile("/source", payload);
  await memory.chmod("/source", 0o640);
  const shell = new Shell({ fs: (mounted(memory, remote)).fuse! }).use(standardCommands());
  try {
    const result = await shell.exec("cp /memory/source /memory/copy");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await memory.readFile("/copy"), payload);
    assert.equal((await memory.stat("/copy")).mode & 0o777, 0o640);
  } finally { await shell.dispose(); }
});

for (const kind of ["s3", "webdav"] as const) {
  for (const direction of ["to-remote", "from-remote"] as const) {
    for (const action of ["copyFile", "cp", "mv"] as const) {
      test(`qualified ${kind} comparison preserves existing-target ${action} capability boundaries ${direction}`, async context => {
        const memory = new MemoryFileSystem();
        const { filesystem: remote, operations } = qualified(kind, memory);
        const source = direction === "to-remote" ? memory : remote;
        const target = direction === "to-remote" ? remote : memory;
        await source.writeFile("/source", payload);
        await target.writeFile("/target", previous);
        await source.writeFile("/sentinel", sentinel);
        await target.writeFile("/sentinel", sentinel);
        const start = operations().length;
        const before = await memory.stat(direction === "to-remote" ? "/source" : "/target");
        assert.equal(await memory.compareEntry(direction === "to-remote" ? "/source" : "/target", remote,
          direction === "to-remote" ? "/target" : "/source"), "distinct");
        assert.equal(await remote.compareEntry(direction === "to-remote" ? "/target" : "/source", memory,
          direction === "to-remote" ? "/source" : "/target"), "distinct");
        assert.deepEqual(await memory.stat(direction === "to-remote" ? "/source" : "/target"), before);
        metadataOnly(operations().slice(start));
        const filesystem = mounted(memory, remote);
        const sourcePath = direction === "to-remote" ? "/memory/source" : "/remote/source";
        const targetPath = direction === "to-remote" ? "/remote/target" : "/memory/target";
        const refused = action === "mv" || action === "cp" && direction === "from-remote";
        const transferStart = operations().length;
        if (action === "copyFile") await filesystem.copyFile(sourcePath, targetPath);
        else {
          const shell = new Shell({ fs: filesystem.fuse! }).use(standardCommands());
          context.after(() => shell.dispose());
          const result = await shell.exec(`${action} ${sourcePath} ${targetPath}`);
          assert.equal(result.exitCode, refused ? 1 : 0, result.stderr);
          if (action === "mv") assert.equal(result.stderr, direction === "to-remote"
            ? `mv: ENOTSUP: cross-device overwrite requires atomic destination and ancestry binding '${targetPath}'\n`
            : `mv: ENOTSUP: move source lacks authoritative snapshot '${sourcePath}'\n`);
          else if (refused) assert.equal(result.stderr, `cp: ENOTSUP: copy requires retained reads '${sourcePath}'\n`);
          else assert.equal(result.stderr, "");
        }
        if (refused) metadataOnly(operations().slice(transferStart));
        assert.deepEqual(await source.readFile("/source"), payload);
        assert.deepEqual(await target.readFile("/target"), refused ? previous : payload);
        assert.deepEqual(await source.readFile("/sentinel"), sentinel);
        assert.deepEqual(await target.readFile("/sentinel"), sentinel);
        assert.deepEqual((await source.readdir("/")).map(entry => entry.name), ["sentinel", "source"]);
        assert.deepEqual((await target.readdir("/")).map(entry => entry.name), ["sentinel", "target"]);
      });
    }
  }

  test(`qualified ${kind} streams mv to a missing destination and removes the source`, async context => {
    const memory = new MemoryFileSystem();
    const { filesystem: remote } = qualified(kind, memory);
    await memory.writeFile("/source", payload);
    await memory.writeFile("/sentinel", sentinel);
    await remote.writeFile("/sentinel", sentinel);
    const shell = new Shell({ fs: (mounted(memory, remote)).fuse! }).use(standardCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec("mv /memory/source /remote/target");
    assert.equal(result.exitCode, 0, result.stderr);
    await assert.rejects(memory.stat("/source"), { code: "ENOENT" });
    assert.deepEqual(await remote.readFile("/target"), payload);
    assert.deepEqual(await memory.readFile("/sentinel"), sentinel);
    assert.deepEqual(await remote.readFile("/sentinel"), sentinel);
    assert.deepEqual((await memory.readdir("/")).map(entry => entry.name), ["sentinel"]);
    assert.deepEqual((await remote.readdir("/")).map(entry => entry.name), ["sentinel", "target"]);
  });

  test(`qualified ${kind} refuses explicit mode preservation before changing the destination`, async context => {
    const memory = new MemoryFileSystem();
    const { filesystem: remote, operations } = qualified(kind, memory);
    await memory.writeFile("/source", payload);
    await remote.writeFile("/target", previous);
    const start = operations().length;
    const shell = new Shell({ fs: (mounted(memory, remote)).fuse! }).use(standardCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec("cp --preserve=mode /memory/source /remote/target");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "cp: ENOTSUP: operation not supported, cp '/remote/target'\n");
    metadataOnly(operations().slice(start));
    assert.deepEqual(await memory.readFile("/source"), payload);
    assert.deepEqual(await remote.readFile("/target"), previous);
    assert.deepEqual((await memory.readdir("/")).map(entry => entry.name), ["source"]);
    assert.deepEqual((await remote.readdir("/")).map(entry => entry.name), ["target"]);
  });

  test(`qualified ${kind} comparison cannot grant unsupported overlay retained reads`, async () => {
    const memory = new MemoryFileSystem();
    const { filesystem: remote, operations } = qualified(kind, memory);
    await memory.writeFile("/source", payload);
    await remote.writeFile("/target", previous);
    const nested = createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/nested": createReadOnlyFileSystem(memory) } });
    const upper = new MemoryFileSystem();
    const overlay = createOverlayFileSystem({ lower: remote, upper });
    const filesystem = mounted(nested, overlay);
    const start = operations().length;
    await assert.rejects(mounted(memory, overlay).copyFile("/remote/target", "/memory/source"), { code: "ENOTSUP" });
    metadataOnly(operations().slice(start));
    assert.deepEqual(await memory.readFile("/source"), payload);
    assert.deepEqual(await remote.readFile("/target"), previous);
    assert.deepEqual(await upper.readdir("/"), []);
    await assert.rejects(filesystem.copyFile("/remote/target", "/memory/nested/source"), { code: "EROFS" });
    assert.deepEqual(await memory.readFile("/source"), payload);
  });

  test(`qualified ${kind} overlay overwrite does not read unsupported lower content`, async () => {
    const memory = new MemoryFileSystem();
    const { filesystem: remote, operations } = qualified(kind, memory);
    await memory.writeFile("/source", payload);
    await remote.writeFile("/target", previous);
    const nested = createMountFileSystem({ root: new MemoryFileSystem(), mounts: { "/nested": createReadOnlyFileSystem(memory) } });
    const upper = new MemoryFileSystem();
    const overlay = createOverlayFileSystem({ lower: remote, upper });
    const start = operations().length;
    await mounted(nested, overlay).copyFile("/memory/nested/source", "/remote/target");
    metadataOnly(operations().slice(start));
    assert.deepEqual(await memory.readFile("/source"), payload);
    assert.deepEqual(await remote.readFile("/target"), previous);
    assert.deepEqual(await upper.readFile("/target"), payload);
    assert.deepEqual(await overlay.readFile("/target"), payload);
    assert.deepEqual((await upper.readdir("/")).map(entry => entry.name), ["target"]);
  });



  test(`unchanged inherited Memory operation mapping remains qualified with ${kind}`, async () => {
    class InheritedMemory extends MemoryFileSystem {}
    const memory = new InheritedMemory();
    const { filesystem: remote } = qualified(kind, memory);
    await memory.writeFile("/source", payload);
    await remote.writeFile("/target", previous);
    assert.notEqual((await memory.stat("/source")).identityScope, undefined);
    assert.equal(await memory.compareEntry("/source", remote, "/target"), "distinct");
    await mounted(memory, remote).copyFile("/memory/source", "/remote/target");
    assert.deepEqual(await memory.readFile("/source"), payload);
    assert.deepEqual(await remote.readFile("/target"), payload);
  });


}

test("qualified S3 permits a retained-source move to a missing remote target", async context => {
  const memory = new MemoryFileSystem();
  const { filesystem: remote, operations } = qualified("s3", memory);
  await memory.writeFile("/source", payload);
  await memory.writeFile("/sentinel", sentinel);
  await remote.writeFile("/sentinel", sentinel);
  const start = operations().length;
  const shell = new Shell({ fs: (mounted(memory, remote)).fuse! }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("mv /memory/source /remote/target");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(operations().slice(start).filter(operation => operation === "putObject").length, 1);
  await assert.rejects(memory.stat("/source"), { code: "ENOENT" });
  assert.deepEqual(await remote.readFile("/target"), payload);
  assert.deepEqual(await memory.readFile("/sentinel"), sentinel);
  assert.deepEqual(await remote.readFile("/sentinel"), sentinel);
  assert.deepEqual((await memory.readdir("/")).map(entry => entry.name), ["sentinel"]);
  assert.deepEqual((await remote.readdir("/")).map(entry => entry.name), ["sentinel", "target"]);
});

test("qualified comparison retains known Memory hardlink and symlink identity", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/source", payload);
  await memory.link("/source", "/hardlink");
  await memory.symlink("/source", "/symlink");
  for (const path of ["/source", "/hardlink", "/symlink"]) {
    assert.equal(await memory.compareEntry("/source", memory, path), "same");
    await assert.rejects(mounted(memory, memory).copyFile("/memory/source", `/remote${path}`), { code: "EINVAL" });
  }
  assert.deepEqual(await memory.readFile("/source"), payload);
});

for (const failure of ["metadata", "cancel", "write"] as const) {
  test(`qualified S3 ${failure} failure preserves both stores`, async () => {
    const memory = new MemoryFileSystem();
    await memory.writeFile("/source", payload);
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
    const remote = new S3FileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) });
    await remote.writeFile("/target", previous);
    const start = service.requests.length;
    armed = true;
    await assert.rejects(mounted(memory, remote).copyFile("/memory/source", "/remote/target", { signal: controller.signal }),
      { code: failure === "cancel" ? "ECANCELED" : "EACCES", path: "/memory/source", dest: "/remote/target" });
    if (failure === "cancel") assert.equal(controller.signal.reason, reason);
    if (failure !== "write") metadataOnly(service.requests.slice(start).map(request => request.operation));
    armed = false;
    assert.deepEqual(await memory.readFile("/source"), payload);
    assert.deepEqual(await remote.readFile("/target"), previous);
    assert.deepEqual(await memory.readdir("/"), [{ name: "source", type: "file" }]);
    assert.deepEqual(await remote.readdir("/"), [{ name: "target", type: "file" }]);
  });
}

test("qualified S3 missing destination race keeps exclusive creation and source bytes", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/source", payload);
  let armed = false;
  const service = new MockS3Client({ buckets: ["bucket"], async authorize(request) {
    if (armed && request.operation === "putObject" && "Key" in request.input && request.input.Key === "target") {
      armed = false;
      await service.putObject({ Bucket: "bucket", Key: "target", Body: previous });
    }
  } });
  const remote = new S3FileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) });
  armed = true;
  await assert.rejects(mounted(memory, remote).copyFile("/memory/source", "/remote/target"), { code: "EEXIST" });
  assert.deepEqual(await memory.readFile("/source"), payload);
  assert.deepEqual(await remote.readFile("/target"), previous);
});

test("Memory authority preserves exact cancellation during peer observation", async () => {
  const memory = new MemoryFileSystem();
  await memory.writeFile("/source", payload);
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "not a missing destination" });
  let armed = false;
  const service = new MockS3Client({ buckets: ["bucket"], authorize(request) {
    if (armed && request.operation === "headObject") controller.abort(reason);
  } });
  const remote = new S3FileSystem({ bucket: "bucket", transport: createS3Transport(service, service.capabilities) });
  await remote.writeFile("/target", previous);
  const start = service.requests.length;
  armed = true;
  await assert.rejects(memory.compareEntry("/source", remote, "/target", { signal: controller.signal }), error => error === reason);
  metadataOnly(service.requests.slice(start).map(request => request.operation));
  armed = false;
  assert.deepEqual(await memory.readFile("/source"), payload);
  assert.deepEqual(await remote.readFile("/target"), previous);
});

test("explicit Memory comparison authority is not shadowed by constructor registration", async () => {
  let calls = 0;
  const denied = new FsError("EACCES", { message: "configured comparison policy" });
  class NegotiatedMemory extends MemoryFileSystem {
    override async compareEntry(): Promise<never> { calls++; throw denied; }
  }
  const memory = new NegotiatedMemory();
  const { filesystem: remote } = qualified("s3");
  await memory.writeFile("/source", payload);
  await remote.writeFile("/target", previous);
  await assert.rejects(mounted(memory, remote).copyFile("/memory/source", "/remote/target"), { code: "EACCES" });
  assert.equal(calls, 1);
  assert.deepEqual(await memory.readFile("/source"), payload);
  assert.deepEqual(await remote.readFile("/target"), previous);
});
