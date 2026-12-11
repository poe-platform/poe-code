import { registerFuseIdentity, resolveFuseIdentity, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFuseDirectory, readFuseFile, renameFusePath, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { runCopy } from "../identity-authority-review/implementation/support.js";
import { compareEntries } from "../../public-comparison.js";
import { standardCommands } from "../../../../src/commands/index.js";
import { FsError } from "../../../../src/contracts/errors.js";

import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

import { createMountFuseFileSystem } from "../../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../../src/fs/readonly/index.js";
import { openRealFuseFileSystem } from "../../../../src/fs/real/index.js";
import { MockS3Client, createS3FuseFileSystem } from "../../../../src/fs/s3/index.js";
import { createWebDavFuseFileSystem } from "../../../../src/fs/webdav/index.js";
import { Shell } from "../../../../src/shell/index.js";
import { MockDav } from "../../webdav/mock.js";

const payload = new Uint8Array([0, 255, 128, 13, 10, 65, 66, 67, 0]);
const previous = new Uint8Array([79, 76, 68, 255]);
const sentinel = new Uint8Array([75, 69, 69, 80]);
type RemoteKind = "s3" | "webdav";
type Action = "copy" | "rename" | "mv";

function opaque<Backend extends object>(backend: Backend): Backend {
  return new Proxy(backend, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function remote(kind: RemoteKind, allowNonAtomicRename = false, independentMemory?: ReturnType<typeof createMemoryFuseFileSystem>) {
  if (kind === "s3") {
    const service = new MockS3Client({ buckets: ["compatibility"], now: () => new Date("2026-08-26T12:00:00Z") });
    const firstClient = opaque(service);
    const secondClient = opaque(service);
    assert.notEqual(firstClient, secondClient);
    const make = (transport: typeof service) => createS3FuseFileSystem({
      bucket: "compatibility", prefix: "same-prefix", transport, allowNonAtomicRename,
    });
    return {
      left: make(firstClient), right: make(secondClient),
      trace: () => service.requests.map(request => ({
        operation: request.operation,
        key: "Key" in request.input ? request.input.Key : "",
      })),
    };
  }
  const service = new MockDav();
  const firstClient = { fetch: (url: string, init: RequestInit) => service.fetch(url, init) };
  const secondClient = { fetch: (url: string, init: RequestInit) => service.fetch(url, init) };
  assert.notEqual(firstClient.fetch, secondClient.fetch);
  const options = { baseUrl: "https://compatibility.invalid/dav/", requestStreamSupport: true, timeoutMs: 3000 };
  const make = (client: typeof firstClient) => independentMemory
    ? service.createIsolatedFileSystem(options)
    : createWebDavFuseFileSystem({ ...options, fetch: client.fetch });
  return {
    left: make(firstClient), right: make(secondClient),
    trace: () => service.requests.map(request => ({
      operation: request.init.method ?? "", key: new URL(request.url).pathname,
      ifMatch: request.headers.get("if-match"), ifNoneMatch: request.headers.get("if-none-match"),
    })),
  };
}

async function bytesAt(filesystem: FuseFileSystem, path: string): Promise<number[] | null> {
  try {
    return [...await readFuseFile(filesystem, path, { maxBytes: 1024 })];
  } catch (error) {
    if (error instanceof FsError && error.code === "ENOENT") return null;
    throw error;
  }
}

async function snapshot(left: FuseFileSystem, right: FuseFileSystem) {
  const entries = async (filesystem: FuseFileSystem) => Promise.all(
    (await readFuseDirectory(filesystem, "/")).map(async entry => ({
      name: new TextDecoder().decode(entry.name), type: entry.type,
      bytes: entry.type === "file" ? await bytesAt(filesystem, `/${new TextDecoder().decode(entry.name)}`) : null,
    })),
  );
  const sorted = (rows: Awaited<ReturnType<typeof entries>>) => rows.sort((a, b) => a.name.localeCompare(b.name));
  return { left: sorted(await entries(left)), right: sorted(await entries(right)) };
}

async function seed(left: FuseFileSystem, right: FuseFileSystem, existing: boolean) {
  await writeFuseFile(left, "/source", payload);
  await writeFuseFile(left, "/keep", sentinel);
  await writeFuseFile(right, "/keep", sentinel);
  if (existing) await writeFuseFile(right, "/target", previous);
}

async function exercise(context: TestContext, settings: {
  filesystem: FuseFileSystem; left: FuseFileSystem; right: FuseFileSystem;
  source: string; target: string; action: Action;
  trace?: () => { operation: string; key: string }[];
  expectedStderr?: string;
}) {
  const { filesystem, left, right, source, target, action, trace } = settings;
  const before = await snapshot(left, right);
  const offset = trace?.().length ?? 0;
  let outcome: object = { status: "success" };
  try {
    if (action === "copy") {
      const result = await runCopy(filesystem, source, target);
      if (result.exitCode !== 0) outcome = { status: "command-error", exitCode: result.exitCode, stderr: result.stderr };
    }
    else if (action === "rename") await renameFusePath(filesystem, source, target);
    else {
      const shell = new Shell({ fs: filesystem }).use(standardCommands());
      try {
        const result = await shell.exec(`mv ${source} ${target}`);
        assert.equal(result.stdout, "");
        if (result.exitCode !== 0) outcome = { status: "command-error", exitCode: result.exitCode, stderr: result.stderr };
        else assert.equal(result.stderr, settings.expectedStderr ?? "");
      } finally { await shell.dispose(); }
    }
  } catch (error) {
    assert.ok(error instanceof FsError, "filesystem failures must retain typed errno");
    outcome = { status: "filesystem-error", code: error.code, syscall: error.syscall, path: error.path, dest: error.dest,
      cause: error.cause instanceof Error ? error.cause.message : null };
  }
  const operations = trace?.().slice(offset) ?? [];
  const after = await snapshot(left, right);
  context.diagnostic(JSON.stringify({ case: context.name, outcome, source, target, action, before, after, operations }));
  if (!("status" in outcome) || outcome.status !== "success") {
    assert.deepEqual(after, before, "this failed operation must not change bytes or namespace");
  }
  assert.deepEqual(outcome, { status: "success" }, "REQUIRED compatibility: distinct-file operation must succeed");
  assert.deepEqual(await bytesAt(left, "/source"), action === "copy" ? [...payload] : null);
  assert.deepEqual(await bytesAt(right, "/target"), [...payload]);
  assert.deepEqual(await bytesAt(left, "/keep"), [...sentinel]);
  assert.deepEqual(await bytesAt(right, "/keep"), [...sentinel]);
  const expected = (entries: typeof before.left, receivesTarget: boolean) => {
    const selected = entries.filter(entry => entry.name !== "target" && !(action !== "copy" && entry.name === "source"));
    if (receivesTarget) selected.push({ name: "target", type: "file", bytes: [...payload] });
    return selected.sort((first, second) => first.name.localeCompare(second.name));
  };
  const sharedBacking = before.right.some(entry => entry.name === "source");
  const expectedLeft = expected(before.left, sharedBacking);
  assert.deepEqual(after.left, expectedLeft);
  assert.deepEqual(after.right, expected(before.right, true));
}

function mounted(left: FuseFileSystem, right: FuseFileSystem) {
  return createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
}

async function realPair(context: TestContext) {
  const root = await mkdtemp(fileURLToPath(new URL("./.real-compatibility-", import.meta.url)));
  context.after(() => rm(root, { recursive: true, force: true }));
  const left = await openRealFuseFileSystem(root), right = await openRealFuseFileSystem(root);
  context.after(async () => { await Promise.all([left.destroy(), right.destroy()]); });
  return { left, right };
}

for (const view of ["independent-memory", "shared-memory", "readonly", "overlay", "registered-forwarder", "opaque", "real-shared-root"] as const) {
  test(`cross-mount overwrite checks qualified storage identity for ${view}`, async context => {
    const pair = view === "real-shared-root" ? await realPair(context)
      : { left: createMemoryFuseFileSystem(), right: createMemoryFuseFileSystem() };
    if (view !== "independent-memory" && view !== "real-shared-root") pair.right = pair.left;
    await seed(pair.left, pair.right, true);
    const readonly = createReadOnlyFuseFileSystem(pair.left);
    const forwarded = { ...readonly };
    if (view === "registered-forwarder") registerFuseIdentity(forwarded, (ino, options) => resolveFuseIdentity(readonly, ino, options));
    const sourceView = view === "registered-forwarder" ? forwarded : view === "readonly" ? readonly
      : view === "overlay" ? createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: pair.left })
      : view === "opaque" ? opaque(readonly) : pair.left;
    const filesystem = mounted(sourceView, pair.right);
    if (view === "opaque") {
      assert.equal(await compareEntries(filesystem, "/left/source", filesystem, "/right/target"), "unknown");
      const before = await snapshot(pair.left, pair.right);
      const result = await runCopy(filesystem, "/left/source", "/right/target");
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /ENOTSUP/u);
      assert.deepEqual(await snapshot(pair.left, pair.right), before);
      return;
    }
    if (view === "registered-forwarder") {
      assert.equal(await compareEntries(filesystem, "/left/keep", filesystem, "/right/keep"), "same");
      const alias = await runCopy(filesystem, "/left/keep", "/right/keep");
      assert.equal(alias.exitCode, 1);
      assert.match(alias.stderr, /same file/u);
      assert.deepEqual(await readFuseFile(pair.left, "/keep"), sentinel);
    }
    assert.equal(await compareEntries(filesystem, "/left/source", filesystem, "/right/target"), "distinct");
    await exercise(context, { filesystem, ...pair, source: "/left/source", target: "/right/target", action: "copy" });
  });
}

for (const view of ["opaque", "real-shared-root"] as const) {
  test(`paired alias control: ${view} does not manufacture disjoint scopes`, async context => {
    const pair = view === "real-shared-root" ? await realPair(context)
      : { left: createMemoryFuseFileSystem(), right: createMemoryFuseFileSystem() };
    if (view === "opaque") pair.right = pair.left;
    await seed(pair.left, pair.right, false);
    const filesystem = mounted(opaque(createReadOnlyFuseFileSystem(pair.left)), opaque(pair.right));
    const before = await snapshot(pair.left, pair.right);
    const result = await runCopy(filesystem, "/left/source", "/right/source");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
    const after = await snapshot(pair.left, pair.right);
    assert.deepEqual(after, before);
    context.diagnostic(JSON.stringify({ case: context.name, expectedCode: "ENOTSUP", before, after }));
  });
}

for (const action of ["rename", "mv"] as const) test(`positive same-mount memory ${action} replaces a distinct file`, async context => {
  const backing = createMemoryFuseFileSystem();
  await seed(backing, backing, true);
  await exercise(context, { filesystem: createMountFuseFileSystem([{path:'/',core:backing,readOnly:false}]), left: backing, right: backing,
    source: "/source", target: "/target", action });
});

test("shared memory mounted twice supports atomically bound cross-mount mv overwrite", async context => {
  const backing = createMemoryFuseFileSystem();
  await seed(backing, backing, true);
  await exercise(context, { filesystem: mounted(backing, backing), left: backing, right: backing,
    source: "/left/source", target: "/right/target", action: "mv" });
});

for (const existing of [false, true]) {
  test(`cross-mount memory mv ${existing ? "replaces existing target" : "publishes missing target"}`, async context => {
    const left = createMemoryFuseFileSystem();
    const right = createMemoryFuseFileSystem();
    await seed(left, right, existing);
    await exercise(context, { filesystem: mounted(left, right), left, right,
      source: "/left/source", target: "/right/target", action: "mv" });
  });
}

for (const kind of ["s3", "webdav"] as const) {
  for (const route of ["direct", "one-mount", "separate-clients"] as const) {
    for (const existing of [false, true]) {
      test(`REQUIRED ${kind} ${route} copy, target ${existing ? "existing" : "missing"}`, async context => {
        const pair = remote(kind);
        await seed(pair.left, pair.right, existing);
        const filesystem = route === "direct" ? pair.left : route === "one-mount"
          ? createMountFuseFileSystem([{path:'/',core:pair.left,readOnly:false}]) : mounted(pair.left, pair.right);
        await exercise(context, { filesystem, ...pair, action: "copy",
          source: route === "separate-clients" ? "/left/source" : "/source",
          target: route === "separate-clients" ? "/right/target" : "/target" });
      });
    }
  }

  for (const route of ["direct", "one-mount"] as const) for (const action of ["rename", "mv"] as const) {
    test(`positive ${kind} ${route} existing-target ${action}${kind === "s3" ? " (non-atomic opt-in)" : " (default lock policy)"}`, async context => {
      const pair = remote(kind, true);
      await seed(pair.left, pair.right, true);
      await exercise(context, { filesystem: route === "direct" ? pair.left : createMountFuseFileSystem([{path:'/',core:pair.left,readOnly:false}]),
        ...pair, source: "/source", target: "/target", action });
    });
  }

  for (const existing of [false, true]) {
    test(`${kind} separate-client cross-mount mv requires guarded publication, existing=${existing}`, async context => {
      const pair = remote(kind, true);
      await seed(pair.left, pair.right, existing);
      const filesystem = mounted(pair.left, pair.right);
      const offset = pair.trace().length;
      await exercise(context, { filesystem, ...pair,
        source: "/left/source", target: "/right/target", action: "mv",
        expectedStderr: kind === "webdav" ? "mv: cannot preserve timestamps for '/right/target': operation not supported; retaining copied data\n" : "",
      });
      if (kind === "webdav") {
        const calls = pair.trace().slice(offset);
        assert.ok(calls.some(call => call.operation === "PUT" && (existing
          ? "ifMatch" in call && typeof call.ifMatch === "string" && call.ifMatch !== "*"
          : "ifNoneMatch" in call && call.ifNoneMatch === "*")));
        assert.ok(calls.some(call => call.operation === "DELETE" && "ifMatch" in call && typeof call.ifMatch === "string" && call.ifMatch !== "*"));
      }
    });
  }

  test(`${kind} cross-mount mv refuses an existing destination when identity is unknown`, async () => {
    const pair = remote(kind, true);
    await seed(pair.left, pair.right, true);
    const filesystem = mounted(opaque(pair.left), opaque(pair.right));
    const before = await snapshot(pair.left, pair.right), offset = pair.trace().length;
    const shell = new Shell({ fs: filesystem }).use(standardCommands());
    try {
      const result = await shell.exec("mv /left/source /right/target");
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /ENOTSUP/u);
      assert.deepEqual(pair.trace().slice(offset).filter(request => !["headObject", "listObjectsV2", "PROPFIND"].includes(request.operation)), []);
      assert.deepEqual(await snapshot(pair.left, pair.right), before);
    } finally { await shell.dispose(); }
  });

  test(`paired ${kind} opaque separate-client alias stays unchanged (traversal may reject first)`, async context => {
    const pair = remote(kind);
    await seed(pair.left, pair.right, false);
    const filesystem = mounted(opaque(createReadOnlyFuseFileSystem(pair.left)), opaque(pair.right));
    const before = await snapshot(pair.left, pair.right);
    const offset = pair.trace().length;

    const result = await runCopy(filesystem, "/left/source", "/right/source");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
    const operations = pair.trace().slice(offset);
    assert.deepEqual(operations.filter(request => !["headObject", "listObjectsV2", "PROPFIND"].includes(request.operation)), []);
    const after = await snapshot(pair.left, pair.right);
    assert.deepEqual(after, before);
    context.diagnostic(JSON.stringify({ case: context.name, expectedCode: "ENOTSUP", before, after, operations }));
  });

  for (const direction of ["to-remote", "from-remote"] as const) {
    for (const existing of [false, true]) {
      test(`REQUIRED memory ${direction} ${kind} copy, target ${existing ? "existing" : "missing"}`, async context => {
        const memory = createMemoryFuseFileSystem();
        const remotePair = remote(kind, false, memory);
        const left = direction === "to-remote" ? memory : remotePair.left;
        const right = direction === "to-remote" ? remotePair.right : memory;
        await seed(left, right, existing);
        await exercise(context, { filesystem: mounted(left, right), left, right, trace: remotePair.trace,
          source: "/left/source", target: "/right/target", action: "copy" });
      });
    }
  }
}

test("declared S3 default rename limit remains typed ENOTSUP and effect-free", async context => {
  const pair = remote("s3");
  await seed(pair.left, pair.right, true);
  const before = await snapshot(pair.left, pair.right);
  const offset = pair.trace().length;
  await assert.rejects(renameFusePath(pair.left, "/source", "/target"), { code: "ENOTSUP" });
  const operations = pair.trace().slice(offset);
  assert.deepEqual(operations.filter(request => request.operation !== "headObject"), [
    { operation: "listObjectsV2", key: "" }, { operation: "listObjectsV2", key: "" },
  ]);
  const after = await snapshot(pair.left, pair.right);
  assert.deepEqual(after, before);
  context.diagnostic(JSON.stringify({ case: context.name, expectedCode: "ENOTSUP", before, after, operations }));
});
