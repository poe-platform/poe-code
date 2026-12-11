import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { PythonFileSystem } from "../src/python/filesystem.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const path of ["/work", "/seed/work"]) {
  test(`quota overlay admissions stay linear with a lower directory at ${path}`, async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, path, { recursive: true });
    const view = createOverlayFuseFileSystem({ upper, lower });
    const lookup = view.lookup;
    let lookups = 0;
    Object.defineProperty(view, "lookup", { configurable: true, get() { lookups++; return lookup; } });
    const quota = createQuotaFuseFileSystem(view, { maxBytes: 128 * 128, maxFileBytes: 128, maxOpenFiles: 64 });
    const py = new PythonFileSystem(quota, { cwd: path }), data = new Uint8Array(128).fill(7);
    try {
      for (let index = 0; index < 128; index++) {
        const fd = await py.dispatch({ op: "open", args: [path + "/file" + index, 66] });
        assert.equal(await py.dispatch({ op: "write", args: [fd, data, 0] }), data.length);
        await py.dispatch({ op: "close", args: [fd] });
        if (index === 63) lookups = 0;
      }
      assert.ok(lookups <= 64 * 12, `64 admissions dispatched ${lookups} lookups`);
      assert.deepEqual(await readFuseFile(quota, path + "/file127"), data);
      await assert.rejects(writeFuseFile(quota, path + "/overflow", bytes("x")), { code: "ENOSPC" });
    } finally { await py.close(); await quota.destroy(); await view.destroy(); await upper.destroy(); await lower.destroy(); }
  });
}

test("quota memory admissions do not dispatch a lookup for every existing file", async () => {
  const raw = createMemoryFuseFileSystem();
  for (let index = 0; index < 64; index++) await writeFuseFile(raw, "/file" + index, bytes("data"));
  const lookup = raw.lookup, sameInode = raw.sameInode;
  let resolutions = 0, comparisons = 0;
  Object.defineProperty(raw, "lookup", { configurable: true, get() { resolutions++; return lookup; } });
  Object.defineProperty(raw, "sameInode", { configurable: true, get() { comparisons++; return sameInode; } });
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 1024 });
  const file = await openFuseFile(quota, "/file0", { flag: "r", access: "readwrite" });
  resolutions = 0; comparisons = 0;
  try {
    for (let index = 0; index < 16; index++) await quota.write!(file.ino, file.fh, 0n, bytes("x"));
    assert.ok(resolutions <= 32, `repeated full traversal dispatched ${resolutions} lookups`);
    assert.ok(comparisons <= 32, `repeated alias traversal dispatched ${comparisons} comparisons`);
    assert.deepEqual(await readFuseFile(raw, "/file0"), bytes("xata"));
  } finally { await file.release(); await quota.destroy(); await raw.destroy(); }
});

test("quota memory admissions do not re-encode every stored filename", async () => {
  const raw = createMemoryFuseFileSystem();
  const content = bytes("data");
  for (let index = 0; index < 64; index++) await writeFuseFile(raw, "/résumé" + index, content);
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 1024 });
  const file = await openFuseFile(quota, "/résumé0", { flag: "r", access: "readwrite" });
  const encode = TextEncoder.prototype.encode;
  let encodings = 0;
  TextEncoder.prototype.encode = function (input) { encodings++; return encode.call(this, input); };
  try {
    for (let index = 0; index < 16; index++) await quota.write!(file.ino, file.fh, 0n, content);
    assert.ok(encodings <= 32, `repeated namespace encoding performed ${encodings} conversions`);
  } finally {
    TextEncoder.prototype.encode = encode;
    await file.release(); await quota.destroy(); await raw.destroy();
  }
});

test("quota memory census counts locked directories and releases directory reservations", async () => {
  const raw = createMemoryFuseFileSystem({ maxMetadataUnits: 8 });
  await mkdirFusePath(raw, "/dir");
  await writeFuseFile(raw, "/file", bytes("a"));
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  try {
    await setattrFusePath(raw, "/dir", { mode: 0 });
    await writeFuseFile(quota, "/file", bytes("b"), { flag: "a" });
    await setattrFusePath(raw, "/dir", { mode: 0o755 });
    await writeFuseFile(quota, "/file", bytes("b"), { flag: "a" });
    assert.deepEqual(await readFuseFile(raw, "/file"), bytes("abb"));
  } finally { await quota.destroy(); await raw.destroy(); }
});

test("quota memory census enforces simultaneous directory metadata reservations", async () => {
  const raw = createMemoryFuseFileSystem({ maxMetadataUnits: 7 });
  await mkdirFusePath(raw, "/dir");
  await writeFuseFile(raw, "/file", bytes("a"));
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  try {
    await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("b")), { code: "ENOSPC" });
    await removeFusePath(raw, "/dir", { recursive: true });
    await quota.write!(file.ino, file.fh, 0n, bytes("b"));
    assert.deepEqual(await readFuseFile(raw, "/file"), bytes("b"));
  } finally { await file.release(); await quota.destroy(); await raw.destroy(); }
});

test("quota falls back when traversal is decorated on an intermediate scope", async () => {
  const raw = createMemoryFuseFileSystem();
  const scoped = scopeFuseFileSystem(raw, () => {}, new AbortController().signal);
  const quota = createQuotaFuseFileSystem(scoped, { maxBytes: 4 });
  const failure = new Error("scoped directory refused");
  scoped.readdir = async () => { throw failure; };
  try { await assert.rejects(writeFuseFile(quota, "/file", bytes("x")), error => error === failure); }
  finally { await quota.destroy(); await scoped.destroy(); await raw.destroy(); }
});

test("quota preserves caller scope charges for the complete admission scan", async () => {
  const admissionCharges = async (decorated: boolean) => {
    const raw = createMemoryFuseFileSystem();
    for (let index = 0; index < 4; index++) await writeFuseFile(raw, "/file" + index, bytes("a"));
    if (decorated) { const readdir = raw.readdir; raw.readdir = (...args) => readdir(...args); }
    let charges = 0;
    const scoped = scopeFuseFileSystem(raw, () => { charges++; }, new AbortController().signal);
    const quota = createQuotaFuseFileSystem(scoped, { maxBytes: 8 });
    const file = await openFuseFile(quota, "/file0", { flag: "r", access: "readwrite" });
    try {
      charges = 0;
      await quota.write!(file.ino, file.fh, 0n, bytes("b"));
      return charges;
    } finally { await file.release(); await quota.destroy(); await scoped.destroy(); await raw.destroy(); }
  };
  assert.equal(await admissionCharges(false), await admissionCharges(true));
});

test("quota memory census observes external additions and removals before every admission", async () => {
  const raw = createMemoryFuseFileSystem(), quota = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  try {
    await writeFuseFile(quota, "/file", bytes("ab"));
    await writeFuseFile(raw, "/external", bytes("cd"));
    await assert.rejects(writeFuseFile(quota, "/file", bytes("x"), { flag: "a" }), { code: "ENOSPC" });
    await removeFusePath(raw, "/external");
    await writeFuseFile(quota, "/file", bytes("x"), { flag: "a" });
    assert.deepEqual(await readFuseFile(raw, "/file"), bytes("abx"));
  } finally { await quota.destroy(); await raw.destroy(); }
});

test("quota falls back to the decorated traversal and preserves its refusal", async () => {
  const raw = createMemoryFuseFileSystem(), quota = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  const failure = new Error("decorated directory refused");
  raw.readdir = async () => { throw failure; };
  try { await assert.rejects(writeFuseFile(quota, "/file", bytes("x")), error => error === failure); }
  finally { await quota.destroy(); await raw.destroy(); }
});

for (const composition of ["scope", "mount", "overlay", "seeded overlay"] as const) {
  test(`quota ${composition} census avoids repeated asynchronous namespace traversal`, async () => {
    const raw = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    if (composition === "seeded overlay") {
      await mkdirFusePath(raw, "/work"); await mkdirFusePath(lower, "/work");
    }
    for (let index = 0; index < 64; index++) await writeFuseFile(raw, "/file" + index, bytes("a"));
    const view = composition === "scope" ? scopeFuseFileSystem(raw, () => {}, new AbortController().signal)
      : composition === "mount" ? createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }])
      : createOverlayFuseFileSystem({ upper: raw, lower });
    const lookup = raw.lookup, sameInode = raw.sameInode;
    let resolutions = 0, comparisons = 0;
    Object.defineProperty(raw, "lookup", { configurable: true, get() { resolutions++; return lookup; } });
    Object.defineProperty(raw, "sameInode", { configurable: true, get() { comparisons++; return sameInode; } });
    const quota = createQuotaFuseFileSystem(view, { maxBytes: 128 });
    const file = await openFuseFile(quota, "/file0", { flag: "r", access: "readwrite" });
    try {
      resolutions = 0; comparisons = 0;
      for (let index = 0; index < 16; index++) await quota.write!(file.ino, file.fh, 0n, bytes("b"));
      assert.ok(resolutions <= 32, `${composition} dispatched ${resolutions} lookups`);
      assert.ok(comparisons <= 32, `${composition} dispatched ${comparisons} comparisons`);
      await writeFuseFile(raw, "/external", new Uint8Array(65));
      await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("c")), { code: "ENOSPC" });
      await removeFusePath(raw, "/external");
      await quota.write!(file.ino, file.fh, 0n, bytes("c"));
      await writeFuseFile(raw, "/file1", new Uint8Array(66));
      await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("d")), { code: "ENOSPC" });
      assert.deepEqual(await readFuseFile(raw, "/file0"), bytes("c"));
    } finally { await file.release(); await quota.destroy(); await view.destroy(); await raw.destroy(); await lower.destroy(); }
  });
}

for (const composition of ["nested scopes", "scoped mount", "mounted scope", "scoped overlay", "seeded overlay"] as const) {
  for (const count of [4, 256]) test(`quota ${composition} preserves charges for ${count} names and aliases`, async () => {
    const charges = async (decorated: boolean) => {
      const raw = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
      if (composition === "seeded overlay") {
        await mkdirFusePath(raw, "/work"); await mkdirFusePath(lower, "/work");
      }
      for (let index = 0; index < count; index++) await writeFuseFile(raw, "/file" + index, bytes("a"));
      const entry = await raw.lookup(raw.root, bytes("file0"));
      const alias = await raw.link!(entry.ino, raw.root, bytes("alias"));
      await raw.forget(alias.ino, 1); await raw.forget(entry.ino, 1);
      // Keep a trailing deleted slot, including a full-page boundary.
      await removeFusePath(raw, "/file1");
      if (decorated) { const readdir = raw.readdir; raw.readdir = (...args) => readdir(...args); }
      const calls: string[] = [], views: ReturnType<typeof createMemoryFuseFileSystem>[] = [];
      const scope = (view: typeof raw, name: string) => {
        const scoped = scopeFuseFileSystem(view, () => { calls.push(name); }, new AbortController().signal);
        views.push(scoped); return scoped;
      };
      let view: typeof raw;
      if (composition === "nested scopes") view = scope(scope(raw, "inner"), "outer");
      else if (composition === "mounted scope") {
        view = createMountFuseFileSystem([{ path: "/", core: scope(raw, "inner"), readOnly: false }]); views.push(view);
      } else {
        const composed = composition === "scoped mount"
          ? createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }])
          : createOverlayFuseFileSystem({ upper: raw, lower });
        views.push(composed); view = scope(composed, "outer");
      }
      const quota = createQuotaFuseFileSystem(view, { maxBytes: 1024 });
      const file = await openFuseFile(quota, "/file0", { flag: "r", access: "readwrite" });
      try {
        calls.length = 0;
        await quota.write!(file.ino, file.fh, 0n, bytes("b"));
        return calls;
      } finally { await file.release(); await quota.destroy(); for (const owned of views.reverse()) await owned.destroy(); await raw.destroy(); await lower.destroy(); }
    };
    assert.deepEqual(await charges(false), await charges(true));
  });
}

for (const composition of ["memory", "seeded overlay"] as const) {
  for (const failure of ["budget", "scope cancellation", "call cancellation", "scan limit", "depth limit"] as const) {
    test(`quota ${composition} census preserves ${failure} and leaves data unchanged`, async () => {
      const raw = createMemoryFuseFileSystem(), scopeAbort = new AbortController(), callAbort = new AbortController();
      const lower = createMemoryFuseFileSystem();
      await mkdirFusePath(raw, "/work"); await mkdirFusePath(lower, "/work");
      const view = composition === "memory" ? raw : createOverlayFuseFileSystem({ upper: raw, lower });
      for (let index = 0; index < 4; index++) await writeFuseFile(raw, "/file" + index, bytes("a"));
      const reason = new Error(failure);
      let remaining = Infinity;
      const scoped = scopeFuseFileSystem(view, () => {
        if (--remaining === 0) {
          if (failure === "scope cancellation") scopeAbort.abort(reason);
          else if (failure === "call cancellation") callAbort.abort(reason);
          else throw reason;
        }
      }, scopeAbort.signal);
      const quota = createQuotaFuseFileSystem(scoped, { maxBytes: 8,
        ...(failure === "scan limit" ? { maxScanEntries: 3 } : {}),
        ...(failure === "depth limit" ? { maxScanDepth: 0 } : {}) });
      const file = await openFuseFile(quota, "/file0", { flag: "r", access: "readwrite" });
      try {
        remaining = failure === "scan limit" || failure === "depth limit" ? Infinity : 5;
        await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("b"), { signal: callAbort.signal }),
          failure === "scan limit" || failure === "depth limit" ? { code: "EFBIG" } : error => error === reason);
        assert.deepEqual(await readFuseFile(raw, "/file0"), bytes("a"));
      } finally { await file.release(); await quota.destroy(); await scoped.destroy(); await view.destroy(); await raw.destroy(); await lower.destroy(); }
    });
  }
}

for (const composition of ["scope", "mount", "overlay", "seeded overlay"] as const) {
  test(`quota ${composition} census charges hardlinks and retained unlinked bytes`, async () => {
    const raw = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    if (composition === "seeded overlay") {
      await mkdirFusePath(raw, "/work"); await mkdirFusePath(lower, "/work");
    }
    await writeFuseFile(raw, "/file", bytes("abc"));
    const entry = await raw.lookup(raw.root, bytes("file"));
    const alias = await raw.link!(entry.ino, raw.root, bytes("alias"));
    await raw.forget(alias.ino, 1); await raw.forget(entry.ino, 1);
    const view = composition === "scope" ? scopeFuseFileSystem(raw, () => {}, new AbortController().signal)
      : composition === "mount" ? createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }])
      : createOverlayFuseFileSystem({ upper: raw, lower });
    const quota = createQuotaFuseFileSystem(view, { maxBytes: 6 });
    const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    try {
      await assert.rejects(quota.append!(file.ino, file.fh, bytes("d")), { code: "ENOSPC" });
      await removeFusePath(raw, "/alias");
      await quota.append!(file.ino, file.fh, bytes("d"));
      await removeFusePath(raw, "/file");
      await writeFuseFile(raw, "/external", bytes("abc"));
      await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("x")), { code: "ENOSPC" });
      await file.release();
      await writeFuseFile(quota, "/new", bytes("abc"));
      assert.deepEqual(await readFuseFile(raw, "/new"), bytes("abc"));
    } finally { await file.release(); await quota.destroy(); await view.destroy(); await raw.destroy(); await lower.destroy(); }
  });
  test(`quota ${composition} refuses decorated traversal after a successful census`, async () => {
    const raw = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    if (composition === "seeded overlay") {
      await mkdirFusePath(raw, "/work"); await mkdirFusePath(lower, "/work");
    }
    await writeFuseFile(raw, "/file", bytes("a"));
    const view = composition === "scope" ? scopeFuseFileSystem(raw, () => {}, new AbortController().signal)
      : composition === "mount" ? createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }])
      : createOverlayFuseFileSystem({ upper: raw, lower });
    const quota = createQuotaFuseFileSystem(view, { maxBytes: 4 });
    const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    const reason = new Error("refused traversal");
    try {
      await quota.write!(file.ino, file.fh, 0n, bytes("b"));
      view.readdir = async () => { throw reason; };
      await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("c")), error => error === reason);
      assert.deepEqual(await readFuseFile(raw, "/file"), bytes("b"));
    } finally { await file.release(); await quota.destroy(); await view.destroy(); await raw.destroy(); await lower.destroy(); }
  });
}

test("overlay census observes lower additions, whiteouts, and retained lower handles", async () => {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/work"); await mkdirFusePath(lower, "/work");
  await writeFuseFile(upper, "/file", bytes("a"));
  const view = createOverlayFuseFileSystem({ upper, lower }), quota = createQuotaFuseFileSystem(view, { maxBytes: 4 });
  const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  try {
    await quota.write!(file.ino, file.fh, 0n, bytes("b"));
    await writeFuseFile(lower, "/external", bytes("abcd"));
    await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("c")), { code: "ENOSPC" });
    const held = await openFuseFile(quota, "/external", { flag: "r", access: "read" });
    try {
      await removeFusePath(view, "/external");
      await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("c")), { code: "ENOSPC" });
      await removeFusePath(lower, "/external");
      await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("c")), { code: "ENOSPC" });
    } finally { await held.release(); }
    await quota.write!(file.ino, file.fh, 0n, bytes("c"));
    assert.deepEqual(await readFuseFile(upper, "/file"), bytes("c"));
  } finally { await file.release(); await quota.destroy(); await view.destroy(); await upper.destroy(); await lower.destroy(); }
});

test("seeded overlay census observes lower file growth and unmatched directory paths", async () => {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/work");
  const view = createOverlayFuseFileSystem({ upper, lower }), quota = createQuotaFuseFileSystem(view, { maxBytes: 4 });
  try {
    await writeFuseFile(quota, "/work/file", bytes("a"));
    await writeFuseFile(lower, "/work/external", new Uint8Array());
    await writeFuseFile(quota, "/work/file", bytes("b"), { flag: "a" });
    await writeFuseFile(lower, "/work/external", bytes("abc"));
    await assert.rejects(writeFuseFile(quota, "/work/file", bytes("c"), { flag: "a" }), { code: "ENOSPC" });
    await removeFusePath(lower, "/work/external");
    await mkdirFusePath(upper, "/other/nested", { recursive: true });
    await mkdirFusePath(lower, "/work/nested");
    await writeFuseFile(lower, "/work/nested/external", bytes("abc"));
    await assert.rejects(writeFuseFile(quota, "/work/file", bytes("c"), { flag: "a" }), { code: "ENOSPC" });
    await removeFusePath(lower, "/work/nested", { recursive: true });
    await writeFuseFile(quota, "/work/file", bytes("c"), { flag: "a" });
    assert.deepEqual(await readFuseFile(quota, "/work/file"), bytes("abc"));
  } finally { await quota.destroy(); await view.destroy(); await upper.destroy(); await lower.destroy(); }
});

for (const layer of ["upper", "lower"] as const) {
  test(`seeded overlay census falls back when ${layer} traversal is decorated`, async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/work");
    const view = createOverlayFuseFileSystem({ upper, lower }), quota = createQuotaFuseFileSystem(view, { maxBytes: 4 });
    const reason = new Error("refused traversal");
    try {
      await writeFuseFile(quota, "/work/file", bytes("a"));
      (layer === "upper" ? upper : lower).readdir = async () => { throw reason; };
      await assert.rejects(writeFuseFile(quota, "/work/file", bytes("b"), { flag: "a" }), error => error === reason);
      assert.deepEqual(await readFuseFile(quota, "/work/file"), bytes("a"));
    } finally { await quota.destroy(); await view.destroy(); await upper.destroy(); await lower.destroy(); }
  });
}

test("quota accounts aliased mounts and shadowed backing entries through the ordinary scan", async () => {
  const root = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/one", bytes("hidden bytes"));
  await writeFuseFile(mounted, "/file", bytes("ab"));
  const view = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false },
    { path: "/one", core: mounted, readOnly: false }, { path: "/two", core: mounted, readOnly: false }]);
  const quota = createQuotaFuseFileSystem(view, { maxBytes: 4 });
  const file = await openFuseFile(quota, "/one/file", { flag: "r", access: "readwrite" });
  try {
    await quota.write!(file.ino, file.fh, 0n, bytes("c"));
    await assert.rejects(quota.append!(file.ino, file.fh, bytes("d")), { code: "ENOSPC" });
    assert.deepEqual(await readFuseFile(quota, "/two/file"), bytes("cb"));
  } finally { await file.release(); await quota.destroy(); await view.destroy(); await root.destroy(); await mounted.destroy(); }
});

test("quota preserves a traversal getter's first refusal", async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/file", bytes("a"));
  const view = scopeFuseFileSystem(raw, () => {}, new AbortController().signal);
  const quota = createQuotaFuseFileSystem(view, { maxBytes: 4 });
  const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  const readdir = raw.readdir, failure = new Error("first traversal refused");
  let first = true;
  Object.defineProperty(raw, "readdir", { configurable: true, get() {
    if (first) { first = false; throw failure; }
    return readdir;
  } });
  try {
    await assert.rejects(quota.write!(file.ino, file.fh, 0n, bytes("b")), error => error === failure);
    assert.deepEqual(await readFuseFile(raw, "/file"), bytes("a"));
  } finally { await file.release(); await quota.destroy(); await view.destroy(); await raw.destroy(); }
});
