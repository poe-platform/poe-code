import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { RustWasmBash, createRustWasmBash } from "./index.js";

for (const [key, script] of [
  ["maxOutputBytes", "printf xy"],
  ["maxInputBytes", ". /input"],
  ["maxSourceBytes", "printf xy"],
  ["maxParseUnits", "printf x; printf y"],
]) {
  test(`Wasm ${key} preserves large allowances, small limits, and zero`, () => {
    const shell = new RustWasmBash({ files: { "/input": "printf xy" } });
    try {
      for (const value of [2 ** 32, 2 ** 32 + 1, 64]) {
        shell.setLimits({ [key]: value });
        const result = shell.execSync(script);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "xy", ""]);
      }
      for (const value of [0, 1]) {
        shell.setLimits({ [key]: value });
        assert.throws(() => shell.execSync(script), { name: "ShellLimitError", limit: key });
      }
    } finally { shell.dispose(); }
  });
}

test("Wasm rejects an invalid limits batch without changing an earlier allowance", () => {
  const shell = new RustWasmBash({ limits: { maxOutputBytes: 2 ** 32 } });
  try {
    assert.throws(() => shell.setLimits({ maxOutputBytes: 0, maxInputBytes: -1 }), RangeError);
    assert.equal(shell.execSync("printf x").stdout, "x");
  } finally { shell.dispose(); }
});

test("Wasm memory quotas admit initialization and seeds before publishing a session", async () => {
  for (const memoryFsOptions of [{maxMetadataUnits: 8}, {maxRetainedBytes: 39}]) {
    assert.throws(() => new RustWasmBash({memoryFsOptions}), {code: "ENOSPC"});
  }
  for (const maxMetadataUnits of [0, -1, 1.5, NaN, null, true]) {
    assert.throws(() => new RustWasmBash({memoryFsOptions: {maxMetadataUnits}}), RangeError);
  }
  for (const memoryFsOptions of [{maxMetadataUnits: 10}, {maxRetainedBytes: 42}]) {
    assert.throws(() => new RustWasmBash({memoryFsOptions, files: {"/a": "x"}}), {code: "ENOSPC"});
  }
  assert.throws(() => new RustWasmBash({memoryFsOptions: {maxFileBytes: 0}, files: {"/a": "x"}}), {code: "EFBIG"});
  // The seeded tree uses eleven units; reading requires an independent handle.
  const bash = new RustWasmBash({memoryFsOptions: {maxMetadataUnits: 12, maxRetainedBytes: 43}, files: {"/a": "x"}});
  try {
    assert.equal(bash.execSync("cat /a").stdout, "x");
    await assert.rejects(writeFuseFile(bash.fs, "/b", new Uint8Array()), {code: "ENOSPC"});
    await assert.rejects(mkdirFusePath(bash.fs, "/new", {recursive:true}), {code: "ENOSPC"});
  } finally { bash.dispose(); }
});

test("Wasm overlay upper preserves configured metadata quota", async () => {
  const bash = new RustWasmBash({profile: "overlay-cow-fs", memoryFsOptions: {maxMetadataUnits: 11}});
  try {
    for (const name of ["a", "b", "c", "d", "e"]) await mkdirFusePath(bash.fs, `/${name}`);
    await assert.rejects(mkdirFusePath(bash.fs, "/f"), {code: "ENOSPC"});
  } finally { bash.dispose(); }
});

test("Wasm handle admission refunds capacity on close", async () => {
  const bash = new RustWasmBash({memoryFsOptions: {maxMetadataUnits: 12}, files: {"/a": "data"}});
  try {
    const entry = await bash.fs.lookup(bash.fs.root, Buffer.from("a"));
    const first = await bash.fs.open(entry.ino, {access:"read"});
    await assert.rejects(bash.fs.open(entry.ino, {access:"read"}), {code: "ENOSPC"});
    await bash.fs.release(entry.ino, first);
    const next = await bash.fs.open(entry.ino, {access:"read"});
    await bash.fs.release(entry.ino, next);
    await bash.fs.forget(entry.ino, 1);
  } finally { bash.dispose(); }
});

test("Wasm failed seed admission retires the allocated session", () => {
  const owner = new RustWasmBash();
  const x = owner.instance.exports;
  let next;
  try {
    assert.throws(() => new RustWasmBash({memoryFsOptions: {maxMetadataUnits: 10}, files: {"/a": "x"}}, owner.instance), {code: "ENOSPC"});
    next = x.safe_bash_create_session(Infinity, Infinity, Infinity, Infinity);
    assert.ok(next > owner.sessionId);
    assert.equal(x.safe_bash_session_snapshot(next - 1, 0), -1);
    assert.ok(x.safe_bash_session_snapshot(owner.sessionId, 0) > 0);
  } finally { if (next) x.safe_bash_destroy_session(next); owner.dispose(); }
});


test("a running command cannot restore its session after a host callback destroys it", t => {
  const bash = new RustWasmBash({ deviceView: "provided" });
  bash.mountDevices();
  const x = bash.instance.exports, old = bash.sessionId;
  let next = 0;
  t.mock.method(globalThis.crypto, "getRandomValues", view => {
    x.safe_bash_destroy_session(old);
    next = x.safe_bash_create_session(Infinity, Infinity, Infinity, Infinity);
    return view.fill(0);
  });
  try {
    bash.execSync("head -c1 /dev/random");
    assert.ok(next > 0);
    assert.equal(x.safe_bash_session_snapshot(old, 0), -1);
    assert.ok(x.safe_bash_session_snapshot(next, 0) > 0);
  } finally { x.safe_bash_destroy_session(next); bash.dispose(); }
});

test("a destroyed session handle cannot read or destroy a later session", () => {
  const bash = new RustWasmBash();
  const x = bash.instance.exports;
  try {
    const stale = x.safe_bash_fork_session(bash.sessionId);
    x.safe_bash_destroy_session(stale);
    for (const create of [() => x.safe_bash_fork_session(bash.sessionId), () => x.safe_bash_create_session(Infinity, Infinity, Infinity, Infinity)]) {
      const next = create();
      assert.equal(x.safe_bash_session_snapshot(stale, 0), -1);
      x.safe_bash_destroy_session(stale);
      assert.ok(x.safe_bash_session_snapshot(next, 0) > 0);
      x.safe_bash_destroy_session(next);
    }
  } finally { bash.dispose(); }
});

test("WASM Bash forceNative enforces memoryFsOptions quotas and execution limits", async () => {
  const bash = createRustWasmBash({
    forceNative: true,
    cwd: "/work",
    memoryFsOptions: { maxFileBytes: 32, maxMetadataUnits: 16 },
    limits: { maxLoopIterations: 25 },
  });
  await mkdirFusePath(bash.fs, "/work", { recursive: true });

  const bigWrite = await bash.exec("head -c 64 /dev/zero > /work/too_big.bin; echo ec=$?");
  assert.match(bigWrite.stdout, /ec=[1-9]/);

  await assert.rejects(() => bash.exec("i=0; while [ $i -lt 100 ]; do i=$((i + 1)); done"), /maxLoopIterations/);
});


test("Wasm memory options reject malformed records without invoking accessors", async () => {
  let reads = 0;
  const accessor = Object.defineProperty({}, "maxBytes", {get() { reads++; return 0; }});
  const unknownAccessor = Object.defineProperty({}, "unknown", {get() { reads++; return 0; }});
  for (const memoryFsOptions of [null, [], 1, "", true, new Date(), Object.create({maxBytes: 0}),
    {unknown: 1}, {maxBytes: -1, unknown: 1}, {[Symbol("maxBytes")]: 0}, accessor, unknownAccessor, {maxFiles: 1}]) {
    assert.throws(() => new RustWasmBash({memoryFsOptions}), TypeError);
  }
  assert.equal(reads, 0);
  for (const key of ["maxBytes", "maxFileBytes", "maxRetainedBytes", "maxMetadataUnits"]) {
    for (const value of [null, -1, 0.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1, true, "10"]) {
      assert.throws(() => new RustWasmBash({memoryFsOptions: {[key]: value}}), RangeError);
    }
    for (const value of [undefined, Infinity]) {
      const shell = new RustWasmBash({memoryFsOptions: {[key]: value}});
      shell.dispose();
    }
  }
  const shell = new RustWasmBash({memoryFsOptions: Object.assign(Object.create(null), {maxBytes: 0})});
  try { await assert.rejects(writeFuseFile(shell.fs, "/a", Buffer.from("x")), {code: "ENOSPC"}); }
  finally { shell.dispose(); }
});
