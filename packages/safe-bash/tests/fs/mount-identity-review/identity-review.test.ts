import { linkFusePath, registerFuseIdentity, resolveFuseIdentity, resolveFusePublicationTarget, readFuseDirectory, readFuseFile, readFuseFileStream, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { runCopy } from "../mount/identity-authority-review/implementation/support.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { FsError } from "../../../src/contracts/index.js";
import type { ErrnoCode } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";

const sentinel = new Uint8Array([...new TextEncoder().encode("independent alias sentinel\n"), 0, 255, 10]);
const previous = new TextEncoder().encode("unrelated destination must survive\n");
const records: Record<string, unknown>[] = [];

type Event = { backend: string; operation: string; path: string; flag?: string; destination?: string; bytes?: number };
type Hooks = {
  acquire?: () => void | Promise<void>;
  beforeCreate?: () => void | Promise<void>;
  afterChunk?: () => Promise<void>;
  failRead?: "acquire" | "after-chunk";
};

function traced(backend: FuseFileSystem, name: string, events: Event[], hooks: Hooks = {}): FuseFileSystem {
  const view: FuseFileSystem = {
    ...backend,
    async open(ino, options) {
      events.push({ backend: name, operation: "open", path: "" });
      await hooks.acquire?.();
      if (hooks.failRead === "acquire") throw new FsError("EIO");
      return backend.open(ino, options);
    },
    async read(ino, fh, offset, length, options) {
      events.push({ backend: name, operation: "read", path: "" });
      if (offset > 0n && hooks.failRead === "after-chunk") throw new FsError("EIO");
      const chunk = await backend.read(ino, fh, offset, length, options);
      if (chunk.length) {
        events.push({ backend: name, operation: "chunk", path: "", bytes: chunk.length });
        await hooks.afterChunk?.();
      }
      return chunk;
    },
    async create(parent, input, options) {
      events.push({ backend: name, operation: "create", path: "/" + new TextDecoder().decode(input), flag: options.flag });
      await hooks.beforeCreate?.();
      return backend.create!(parent, input, options);
    },
    async write(...args) {
      const count = await backend.write!(...args);
      events.push({ backend: name, operation: "write", path: "", bytes: count });
      return count;
    },
  };
  registerFuseIdentity(view, (ino, options) => resolveFuseIdentity(backend, ino, options));
  return view;
}

async function snapshot(backend: FuseFileSystem): Promise<Record<string, unknown>> {
  const entries: Record<string, unknown> = {};
  async function visit(path: string): Promise<void> {
    const metadata = await statFusePath(backend, path, { followFinal: false });
    const state: Record<string, unknown> = {
      type: metadata.type, mode: metadata.mode, size: metadata.size,
      dev: metadata.dev, ino: metadata.ino, nlink: metadata.nlink,
    };
    entries[path] = state;
    if (metadata.type === "file") {
      const bytes = await readFuseFile(backend, path, { maxBytes: 1024 * 1024 });
      state.base64 = Buffer.from(bytes).toString("base64");
      state.sha256 = createHash("sha256").update(bytes).digest("hex");
    } else if (metadata.type === "symlink") {
      state.target = await readlinkFusePath(backend, path);
    } else {
      delete state.size;
      for (const entry of await readFuseDirectory(backend, path)) await visit(`${path === "/" ? "" : path}/${new TextDecoder().decode(entry.name)}`);
    }
  }
  await visit("/");
  return entries;
}

function errorRecord(error: unknown): unknown {
  return error instanceof FsError
    ? { name: error.name, code: error.code, syscall: error.syscall, path: error.path, dest: error.dest }
    : error instanceof Error ? { name: error.name, message: error.message } : error ?? null;
}

async function exercise(
  name: string, mount: FuseFileSystem, roots: Record<string, FuseFileSystem>, events: Event[],
  source = "/left/file", destination = "/right/target", options: { exclusive?: boolean; publication?: boolean } = {},
) {
  const capture = async () => Object.fromEntries(await Promise.all(
    Object.entries(roots).map(async ([label, backend]) => [label, await snapshot(backend)]),
  ));
  const before = await capture();
  events.length = 0;
  let failure: unknown;
  try {
    if (options.publication) {
      const target = await resolveFusePublicationTarget(mount, destination);
      try {
        const entry = await mount.publish!(target.parent, target.name, readFuseFileStream(mount, source), {
          expected: options.exclusive ? null : target.entry?.attr.revision ?? null,
        });
        await mount.forget(entry.ino, 1);
      } finally { await target.forget(); }
    } else if (options.exclusive) {
      await writeFuseFile(mount, destination, readFuseFileStream(mount, source), { flag: "wx" });
    } else {
      const result = await runCopy(mount, source, destination);
      if (result.exitCode !== 0) failure = result.stderr;
    }
  }
  catch (error) { failure = error; }
  const operationEvents = [...events];
  const afterState = await capture();
  const record: Record<string, unknown> = { name, source, destination, options: { exclusive: options.exclusive ?? false }, before, after: afterState, failure: errorRecord(failure), events: operationEvents };
  records.push(record);
  return { before, after: afterState, failure, events: operationEvents, source, destination, record };
}

function boundary(result: Awaited<ReturnType<typeof exercise>>, code: ErrnoCode): void {
  if (result.failure instanceof FsError) assert.equal(result.failure.code, code);
  else assert.match(String(result.failure), code === "EINVAL" ? /same file/u : new RegExp(code));
}

function untouched(result: Awaited<ReturnType<typeof exercise>>, code: ErrnoCode): void {
  assert.deepEqual(result.after, result.before, "all source/destination bytes, links and namespace survive");
  boundary(result, code);
  assert.deepEqual(result.events.filter((event) => ["write", "publish"].includes(event.operation)), [], "reject before target write entry");
}

function order(events: Event[], ...operations: string[]): void {
  let previousIndex = -1;
  for (const operation of operations) {
    const index = events.findIndex((event, position) => position > previousIndex && event.operation === operation);
    assert.ok(index > previousIndex, `${operation} missing/out of order: ${JSON.stringify(events)}`);
    previousIndex = index;
  }
}

function copied(events: Event[]): void {
  order(events, "open", "read", "chunk", "write");
}

async function realPair(context: TestContext) {
  const root = await mkdtemp(fileURLToPath(new URL(".fixture-", import.meta.url)));
  context.after(() => rm(root, { recursive: true, force: true }));
  const left = await openRealFuseFileSystem(root);
  const right = await openRealFuseFileSystem(root);
  await writeFuseFile(left, "/file", sentinel);
  context.after(async () => { await Promise.all([left.destroy(), right.destroy()]); });
  return { left, right };
}

function outer(left: FuseFileSystem, right: FuseFileSystem): FuseFileSystem {
  return createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
}

const aliases = [
  { name: "real same-path across same-root instances", alias: "same-path", wrap: "none" },
  { name: "real hardlink across same-root instances", alias: "hardlink", wrap: "none" },
  { name: "real symlink across same-root instances", alias: "symlink", wrap: "none" },
  { name: "nested mounts retain real same-path identity", alias: "same-path", wrap: "nested" },
  { name: "readonly over nested mount retains real hardlink identity", alias: "hardlink", wrap: "readonly" },
  { name: "overlay lower read aliases direct real destination", alias: "same-path", wrap: "lower" },
  { name: "overlay upper read aliases direct real symlink destination", alias: "symlink", wrap: "upper" },
] as const;

for (const row of aliases) {
  test(row.name, async (context) => {
    const { left, right } = await realPair(context);
    const destination = row.alias === "same-path" ? "/file" : "/alias";
    if (row.alias === "hardlink") await linkFusePath(left, "/file", destination);
    if (row.alias === "symlink") await symlinkFusePath(left, "/file", destination);
    const events: Event[] = [];
    let reader = traced(left, "real-left", events);
    let source = "/left/file";
    const roots: Record<string, FuseFileSystem> = { left, right };
    if (row.wrap === "nested" || row.wrap === "readonly") {
      reader = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/inner",core:reader,readOnly:false}]);
      source = "/left/inner/file";
      if (row.wrap === "readonly") reader = createReadOnlyFuseFileSystem(reader);
    } else if (row.wrap === "lower" || row.wrap === "upper") {
      const other = createMemoryFuseFileSystem();
      roots.otherLayer = other;
      reader = createOverlayFuseFileSystem(row.wrap === "lower" ? { lower: reader, upper: other } : { lower: other, upper: reader });
    }
    const result = await exercise(row.name, outer(reader, traced(right, "real-right", events)), roots, events, source, `/right${destination}`);
    untouched(result, "EINVAL");
  });
}

for (const hardlink of [false, true]) {
  test(`memory shared backend ${hardlink ? "nested hardlink" : "same-path"} alias`, async () => {
    const backend = createMemoryFuseFileSystem();
    await writeFuseFile(backend, "/file", sentinel);
    if (hardlink) await linkFusePath(backend, "/file", "/alias");
    const events: Event[] = [];
    const reader = traced(backend, "memory-left", events);
    const writer = traced(backend, "memory-right", events);
    const target = hardlink ? createMountFuseFileSystem([{path:'/',core:writer,readOnly:false}]) : writer;
    const name = `memory shared backend ${hardlink ? "nested hardlink" : "same-path"} alias`;
    untouched(await exercise(name, outer(reader, target), { backend }, events, "/left/file", hardlink ? "/right/alias" : "/right/file"), "EINVAL");
  });
}

function colliding(backend: FuseFileSystem): FuseFileSystem {
  const lookup = backend.lookup.bind(backend);
  backend.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, dev: 7n, ino: 11n } };
  };
  return backend;
}

test("distinct synthetic dev/ino collisions still perform the copy", async () => {
  const left = colliding(createMemoryFuseFileSystem());
  const right = colliding(createMemoryFuseFileSystem());
  await writeFuseFile(left, "/file", sentinel);
  await writeFuseFile(right, "/target", previous);
  const events: Event[] = [];
  const result = await exercise("distinct synthetic dev/ino collisions still perform the copy", outer(traced(left, "left", events), traced(right, "right", events)), { left, right }, events);
  assert.equal(result.failure, undefined);
  assert.deepEqual(await readFuseFile(left, "/file"), sentinel);
  assert.deepEqual(await readFuseFile(right, "/target"), sentinel);
  assert.deepEqual(result.after.left, result.before.left);
  copied(result.events);
});

test("equal-content real files are not samefile or a no-op", async (context) => {
  const { left, right } = await realPair(context);
  await writeFuseFile(right, "/target", sentinel);
  assert.notEqual((await statFusePath(left, "/file")).ino, (await statFusePath(right, "/target")).ino);
  const events: Event[] = [];
  const result = await exercise("equal-content real files are not samefile or a no-op", outer(traced(left, "left", events), traced(right, "right", events)), { left, right }, events);
  assert.equal(result.failure, undefined);
  assert.deepEqual(result.after, result.before);
  copied(result.events);
});

test("distinct real roots with identical local pathname remain copyable", async (context) => {
  const { left } = await realPair(context);
  const { right } = await realPair(context);
  await writeFuseFile(right, "/file", previous);
  const events: Event[] = [];
  const result = await exercise("distinct real roots with identical local pathname remain copyable", outer(traced(left, "left", events), traced(right, "right", events)), { left, right }, events, "/left/file", "/right/file");
  assert.equal(result.failure, undefined);
  assert.deepEqual(result.after.left, result.before.left);
  assert.deepEqual(await readFuseFile(right, "/file"), sentinel);
  copied(result.events);
});

test("exclusive real alias rejects EEXIST before either stream", async (context) => {
  const { left, right } = await realPair(context);
  await linkFusePath(left, "/file", "/target");
  const events: Event[] = [];
  untouched(await exercise("exclusive real alias rejects EEXIST before either stream", outer(traced(left, "left", events), traced(right, "right", events)), { left, right }, events, "/left/file", "/right/target", { exclusive: true }), "EEXIST");
});

test("readonly destination rejects EROFS before either stream", async (context) => {
  const { left, right } = await realPair(context);
  await writeFuseFile(right, "/target", previous);
  const events: Event[] = [];
  untouched(await exercise("readonly destination rejects EROFS before either stream", outer(traced(left, "left", events), createReadOnlyFuseFileSystem(traced(right, "right", events))), { left, right }, events), "EROFS");
});

test("exclusive target created during stream acquisition is preserved", async (context) => {
  const { left, right } = await realPair(context);
  const events: Event[] = [];
  let insertedState: Record<string, unknown> | undefined;
  const reader = traced(left, "left", events, { async acquire() {
    events.push({ backend: "race", operation: "target.create", path: "/target" });
    await linkFusePath(right, "/file", "/target");
    insertedState = { left: await snapshot(left), right: await snapshot(right) };
  } });
  const writer = traced(right, "right", events);
  const result = await exercise("exclusive target created during stream acquisition is preserved", outer(reader, writer), { left, right }, events);
  result.record.insertedState = insertedState;
  boundary(result, "EEXIST");
  assert.deepEqual(result.after, insertedState, "failed exclusive publication preserves exactly the externally inserted hardlink state");
  assert.deepEqual(await readFuseFile(left, "/file"), sentinel);
  assert.deepEqual(await readFuseFile(right, "/target"), sentinel);
  assert.equal((await statFusePath(left, "/file")).ino, (await statFusePath(right, "/target")).ino);
  assert.deepEqual((await readFuseDirectory(right, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["file", "target"]);
  order(result.events, "open", "target.create");
  assert.equal(result.events.some(event => event.operation === "write"), false);
});

test("synchronous source acquisition failure preserves real destination", async (context) => {
  const { left, right } = await realPair(context);
  await writeFuseFile(right, "/target", previous);
  const events: Event[] = [];
  const result = await exercise("synchronous source acquisition failure preserves real destination", outer(traced(left, "left", events, { failRead: "acquire" }), traced(right, "right", events)), { left, right }, events);
  boundary(result, "EIO");
  assert.deepEqual(result.after, result.before);
  assert.deepEqual(result.events, [{ backend: "left", operation: "open", path: "" }]);
});

for (const mode of ["source-failure", "publication-failure", "exclusive-race"] as const) {
  test(`overlay destination preserves namespace on ${mode}`, async (context) => {
    const { left } = await realPair(context);
    const upper = createMemoryFuseFileSystem();
    const lower = createMemoryFuseFileSystem();
    if (mode !== "exclusive-race") await writeFuseFile(upper, "/target", previous);
    const events: Event[] = [];
    let insertedTarget: unknown;
    const hooks: Hooks = mode === "source-failure" ? { failRead: "after-chunk" } : mode === "exclusive-race" ? {
      async afterChunk() {
        events.push({ backend: "race", operation: "target.create", path: "/target" });
        await writeFuseFile(upper, "/target", previous, { flag: "wx" });
        insertedTarget = (await snapshot(upper))["/target"];
      },
    } : {};
    const destination = createOverlayFuseFileSystem({ lower, upper });
    const publish = upper.publish!.bind(upper);
    upper.publish = async (parent, input, source, options) => {
      events.push({ backend: "upper", operation: "publish", path: "/" + new TextDecoder().decode(input) });
      if (mode === "publication-failure") {
        for await (const ignoredChunk of source) { /* Drain the private input before reporting failure. */ }
        throw new FsError("EACCES");
      }
      return publish(parent, input, source, options);
    };
    const result = await exercise(`overlay destination preserves namespace on ${mode}`, outer(traced(left, "left", events, hooks), destination), { left, upper, lower }, events, "/left/file", "/right/target", { publication: true, exclusive: mode === "exclusive-race" });
    if (mode === "exclusive-race") result.record.insertedTarget = insertedTarget;
    boundary(result, mode === "source-failure" ? "EIO" : mode === "publication-failure" ? "EACCES" : "EEXIST");
    assert.deepEqual(result.after.left, result.before.left);
    assert.deepEqual(result.after.lower, result.before.lower);
    assert.deepEqual(await readFuseFile(destination, "/target"), previous);
    assert.deepEqual((await readFuseDirectory(upper, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["target"], "no staged files survive");
    if (mode !== "exclusive-race") assert.deepEqual(result.after.upper, result.before.upper);
    else assert.deepEqual(result.after.upper["/target"], insertedTarget);
    order(result.events, "open", "read", "chunk");
    assert.ok(result.events.some(event => event.backend === "upper" && event.operation === "publish" && event.path === "/target"));
    assert.equal(result.events.some(event => event.backend === "upper" && event.operation === "write"), false);
  });
}

after(async () => {
  if (process.env.MOUNT_IDENTITY_REVIEW_EVIDENCE) {
    await writeFile(process.env.MOUNT_IDENTITY_REVIEW_EVIDENCE, `${JSON.stringify(records, (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value, 2)}\n`);
  }
});
