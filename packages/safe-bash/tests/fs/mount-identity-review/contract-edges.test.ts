import { linkFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, registerFuseIdentity, resolveFuseIdentity, statFusePath, writeFuseFile, type FuseFileSystem, type FuseStat } from "@poe-code/safe-fs/runtime-core";
import { runCopy } from "../mount/identity-authority-review/implementation/support.js";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { after, test } from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import type { ErrnoCode, FsOptions, WriteFileOptions } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

const bytes = new Uint8Array([115, 99, 111, 112, 101, 0, 255, 10]);
const previous = new Uint8Array([111, 108, 100, 0, 254]);
const observations: Record<string, unknown>[] = [];
const scopes = new Map<object | symbol, number>();
type Event = { backend: string; operation: string; path: string; flag?: string; size?: number };
type Hooks = {
  metadata?: (stat: FuseStat, path: string) => FuseStat;
  lstat?: (path: string, options: FsOptions) => Promise<void>;
  beforeWrite?: (path: string, options: WriteFileOptions) => Promise<void>;
  qualified?: boolean;
};

function scopeId(scope: object | symbol | undefined): number | null {
  if (scope === undefined) return null;
  if (!scopes.has(scope)) scopes.set(scope, scopes.size + 1);
  return scopes.get(scope)!;
}

function trace(backend: FuseFileSystem, name: string, events: Event[], hooks: Hooks = {}): FuseFileSystem {
  const view: FuseFileSystem = {
    ...backend,
    async lookup(parent, input, options = {}) {
      const path = "/" + new TextDecoder().decode(input);
      await hooks.lstat?.(path, options);
      const entry = await backend.lookup(parent, input, options);
      return hooks.metadata ? { ...entry, attr: hooks.metadata(entry.attr, path) } : entry;
    },
    async open(ino, options) {
      events.push({ backend: name, operation: "open", path: "" });
      return backend.open(ino, options);
    },
    async read(...args) {
      const chunk = await backend.read(...args);
      events.push({ backend: name, operation: "read", path: "", size: chunk.length });
      return chunk;
    },
    async create(parent, input, options) {
      const path = "/" + new TextDecoder().decode(input);
      events.push({ backend: name, operation: "create", path, flag: options.flag });
      await hooks.beforeWrite?.(path, options);
      return backend.create!(parent, input, options);
    },
    async write(...args) {
      events.push({ backend: name, operation: "write", path: "", size: args[3].byteLength });
      return backend.write!(...args);
    },
  };
  if (hooks.qualified !== false) registerFuseIdentity(view, (ino, options) => resolveFuseIdentity(backend, ino, options));
  return view;
}

async function snapshot(filesystem: FuseFileSystem): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  async function visit(path: string): Promise<void> {
    const stat = await statFusePath(filesystem, path, {followFinal:false});
    const entry: Record<string, unknown> = { type: stat.type, mode: stat.mode, dev: stat.dev, ino: stat.ino, nlink: stat.nlink, scope: scopeId(stat.identityDomain) };
    result[path] = entry;
    if (stat.type === "file") entry.bytesBase64 = Buffer.from(await readFuseFile(filesystem, path, { maxBytes: 1024 * 1024 })).toString("base64");
    if (stat.type === "symlink") entry.target = await readlinkFusePath(filesystem, path);
    if (stat.type === "directory") for (const child of await readFuseDirectory(filesystem, path)) await visit(`${path === "/" ? "" : path}/${new TextDecoder().decode(child.name)}`);
  }
  await visit("/");
  return result;
}

async function exercise(name: string, filesystem: FuseFileSystem, roots: Record<string, FuseFileSystem>, events: Event[], source: string, destination: string, options: FsOptions = {}) {
  const capture = async () => Object.fromEntries(await Promise.all(Object.entries(roots).map(async ([name, root]) => [name, await snapshot(root)])));
  const before = await capture();
  events.length = 0;
  let failure: unknown;
  try {
    const result = await runCopy(filesystem, source, destination, options.signal);
    if (result.exitCode !== 0) failure = result.stderr;
  }
  catch (error) { failure = error; }
  const actualEvents = [...events];
  const afterState = await capture();
  const record: Record<string, unknown> = { name, source, destination, before, after: afterState, events: actualEvents, failure: failure instanceof FsError ? { code: failure.code, syscall: failure.syscall, path: failure.path, dest: failure.dest } : failure instanceof Error ? failure.message : failure ?? null };
  observations.push(record);
  return { before, after: afterState, events: actualEvents, failure, record, source, destination };
}

function boundary(result: Awaited<ReturnType<typeof exercise>>, code: ErrnoCode): void {
  assert.equal(typeof result.failure, "string");
  assert.match(String(result.failure), code === "EINVAL" ? /same file/u : new RegExp(code));

}

function mount(left: FuseFileSystem, right: FuseFileSystem): FuseFileSystem {
  return createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
}

const invalid = [
  { name: "missing scope", field: "identityDomain", value: undefined },
  { name: "null scope", field: "identityDomain", value: null },
  { name: "string scope", field: "identityDomain", value: "native" },
  { name: "function scope", field: "identityDomain", value: () => {} },
  { name: "negative device", field: "dev", value: -1 },
  { name: "negative inode", field: "ino", value: -1 },
  { name: "unsafe inode", field: "ino", value: Number.MAX_SAFE_INTEGER + 1 },
  { name: "nonfinite device", field: "dev", value: NaN },
  { name: "missing inode", field: "ino", value: undefined },
] as const;

for (const row of invalid) {
  test(`unknown identity: ${row.name} rejects before acquisition in both directions`, async () => {
    const left = createMemoryFuseFileSystem();
    const right = createMemoryFuseFileSystem();
    await writeFuseFile(left, "/file", bytes);
    await writeFuseFile(right, "/file", previous);
    const events: Event[] = [];
    const broken = trace(left, "broken", events, { qualified: false, metadata(stat, path) {
      return path === "/file" ? Object.defineProperty(stat, row.field, { value: row.value, enumerable: true }) : stat;
    } });
    const filesystem = mount(broken, trace(right, "complete", events));
    for (const [source, destination] of [["/left/file", "/right/file"], ["/right/file", "/left/file"]] as const) {
      const result = await exercise(row.name, filesystem, { left, right }, events, source, destination);
      boundary(result, "ENOTSUP");
      assert.deepEqual(result.after, result.before);
      assert.deepEqual(result.events, [], "unknown identity rejects before eager source acquisition and writes");
    }
  });
}

test("truthful disjoint object scopes permit synthetic coordinate collisions without coercion", async () => {
  const left = createMemoryFuseFileSystem();
  const right = createMemoryFuseFileSystem();
  await writeFuseFile(left, "/file", bytes);
  await writeFuseFile(right, "/file", previous);
  const events: Event[] = [];
  const opaque = () => ({ toString() { throw new Error("forbidden scope coercion"); }, [Symbol.toPrimitive]() { throw new Error("forbidden scope coercion"); } });
  const scoped = (backend: FuseFileSystem, name: string) => {
    const identityDomain = opaque();
    return trace(backend, name, events, { metadata(stat) { return { ...stat, identityDomain, dev: 7n, ino: 11n }; } });
  };
  const result = await exercise("truthful disjoint object scopes", mount(scoped(left, "left"), scoped(right, "right")), { left, right }, events, "/left/file", "/right/file");
  assert.equal(result.failure, undefined);
  assert.deepEqual(result.after.left, result.before.left);
  assert.deepEqual(await readFuseFile(right, "/file"), bytes);
  assert.ok(result.events.some((event) => event.operation === "read"));
  assert.ok(result.events.some((event) => event.operation === "write"));
});

test("prototype scope getter survives readonly and nested mount without premature source acquisition", async () => {
  const backend = createMemoryFuseFileSystem();
  await writeFuseFile(backend, "/file", bytes);
  await linkFusePath(backend, "/file", "/target");
  const events: Event[] = [];
  let getterReads = 0;
  const decorated = trace(backend, "source", events, { metadata(stat) {
    const { identityDomain, ...rest } = stat;
    return Object.setPrototypeOf(rest, { get identityDomain() { getterReads++; return identityDomain; } });
  } });
  const nested = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/nested",core:createReadOnlyFuseFileSystem(decorated),readOnly:false}]);
  const filesystem = mount(nested, trace(backend, "target", events));
  const result = await exercise("getter forwarding", filesystem, { backend }, events, "/left/nested/file", "/right/target");
  result.record.getterReads = getterReads;
  boundary(result, "EINVAL");
  assert.deepEqual(result.after, result.before);
  assert.deepEqual(result.events, []);
  assert.ok(getterReads > 0);
  assert.equal((await statFusePath(nested, "/nested/file")).identityDomain, (await statFusePath(backend, "/file")).identityDomain);
});

test("overlay copy-up replaces exposed backing identity and permits a truly distinct subsequent copy", async () => {
  const upper = createMemoryFuseFileSystem();
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes);
  const events: Event[] = [];
  const overlay = createOverlayFuseFileSystem({ upper: trace(upper, "upper", events), lower: trace(lower, "lower", events) });
  const view = createReadOnlyFuseFileSystem(overlay);
  const filesystem = mount(view, trace(lower, "target", events));
  const lowerIdentity = await statFusePath(lower, "/file");
  assert.equal((await statFusePath(filesystem, "/left/file")).identityDomain, lowerIdentity.identityDomain);
  const rejected = await exercise("overlay before copy-up", filesystem, { upper, lower }, events, "/left/file", "/right/file");
  boundary(rejected, "EINVAL");
  assert.deepEqual(rejected.after, rejected.before);
  assert.deepEqual(rejected.events, []);
  await writeFuseFile(overlay, "/file", previous);
  const upperIdentity = await statFusePath(upper, "/file");
  for (const method of ["stat", "lstat"] as const) {
    const exposed = await statFusePath(filesystem, "/left/file", { followFinal: method === "stat" });
    assert.equal(exposed.identityDomain, upperIdentity.identityDomain);
    assert.equal(exposed.dev, upperIdentity.dev);
    assert.equal(exposed.ino, upperIdentity.ino);
    assert.notEqual(exposed.identityDomain, lowerIdentity.identityDomain);
  }
  assert.deepEqual(await readFuseFile(lower, "/file"), bytes);
  const copied = await exercise("overlay after copy-up", filesystem, { upper, lower }, events, "/left/file", "/right/file");
  assert.equal(copied.failure, undefined);
  assert.deepEqual(copied.after.upper, copied.before.upper);
  assert.deepEqual(await readFuseFile(lower, "/file"), previous);
});

test("new repeated-backend constructor input retains hardlink protection and rejects duplicate mount paths", async () => {
  const backend = createMemoryFuseFileSystem();
  await writeFuseFile(backend, "/file", bytes);
  await linkFusePath(backend, "/file", "/target");
  const events: Event[] = [];
  const shared = trace(backend, "shared", events);
  const filesystem = mount(shared, shared);
  const result = await exercise("repeated backend hardlink", filesystem, { backend }, events, "/left/file", "/right/target");
  boundary(result, "EINVAL");
  assert.deepEqual(result.after, result.before);
  assert.deepEqual(result.events, []);
  assert.throws(() => createMountFuseFileSystem([{path:'/',core:backend,readOnly:false},{path:"/same",core:backend,readOnly:false},{path:"/same/.",core:createMemoryFuseFileSystem(),readOnly:false}]), (error) => error instanceof FsError && error.code === "EINVAL");
  const copied = await exercise("repeated backend distinct target", filesystem, { backend }, events, "/left/file", "/right/new");
  assert.equal(copied.failure, undefined);
  assert.deepEqual(await readFuseFile(backend, "/file"), bytes);
  assert.deepEqual(await readFuseFile(backend, "/new"), bytes);
});

{
  test("default missing-target copy uses exclusive creation", async () => {
    const backend = createMemoryFuseFileSystem();
    await writeFuseFile(backend, "/file", bytes);
    const events: Event[] = [];
    let inserted: Record<string, unknown> | undefined;
    const target = trace(backend, "target", events, { async beforeWrite(path) {
      await linkFusePath(backend, "/file", path);
      inserted = await snapshot(backend);
      events.push({ backend: "external-writer", operation: "link", path });
    } });
    const result = await exercise("default missing target race", mount(trace(backend, "source", events, {}), target), { backend }, events, "/left/file", "/right/new");
    result.record.inserted = inserted;
    boundary(result, "EEXIST");
    assert.deepEqual(result.after.backend, inserted);
    assert.deepEqual(await readFuseFile(backend, "/file"), bytes);
    assert.deepEqual(await readFuseFile(backend, "/new"), bytes);
    assert.equal(result.events.find((event) => event.operation === "create")?.flag, "wx");
  });
}

for (const wrapped of [false, true]) {
  test(`ENOENT-shaped cancellation during target lookup is not missing-file permission, overlay=${wrapped}`, async () => {
    const left = createMemoryFuseFileSystem();
    const right = createMemoryFuseFileSystem();
    await writeFuseFile(left, "/file", bytes);
    await writeFuseFile(right, "/target", previous);
    const controller = new AbortController();
    const reason = new FsError("ENOENT", { syscall: "caller-abort", path: "/cancellation" });
    const events: Event[] = [];
    const target = trace(right, "target", events, { async lstat(path, options) {
      if (path === "/target") {
        assert.ok(options.signal);
        controller.abort(reason);
        throw reason;
      }
    } });
    const upper = createMemoryFuseFileSystem();
    const selected = wrapped ? createOverlayFuseFileSystem({ upper, lower: target }) : target;
    const result = await exercise(`ENOENT cancellation ${wrapped}`, mount(trace(left, "source", events), selected), { left, right, upper }, events, "/left/file", "/right/target", { signal: controller.signal });
    result.record.sameAbortReason = result.failure === reason;
    assert.equal(result.failure, reason);
    assert.deepEqual(result.after, result.before);
    assert.deepEqual(result.events, []);
  });
}

test("unknown same-mount identity cannot delegate to an arbitrary destructive copyFile method", async () => {
  const backend = createMemoryFuseFileSystem();
  await writeFuseFile(backend, "/file", bytes);
  await linkFusePath(backend, "/file", "/target");
  const events: Event[] = [];
  const unsafe = trace(backend, "generic", events, { qualified: false });
  unsafe.sameInode = async () => undefined;
  const filesystem = createMountFuseFileSystem([{path:'/',core:unsafe,readOnly:false}]);
  const result = await exercise("unknown same-mount delegation", filesystem, { backend }, events, "/file", "/target");
  boundary(result, "ENOTSUP");
  assert.deepEqual(result.after, result.before);
  assert.deepEqual(result.events, []);
});

after(async () => {
  if (process.env.IDENTITY_EDGE_EVIDENCE) await writeFile(process.env.IDENTITY_EDGE_EVIDENCE, `${JSON.stringify(observations, (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value, 2)}\n`);
});
