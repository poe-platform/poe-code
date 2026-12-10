import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";

const bytes = (value: string) => new TextEncoder().encode(value);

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

test("quota memory census preserves permission refusal and releases directory reservations", async () => {
  const raw = createMemoryFuseFileSystem({ maxMetadataUnits: 8 });
  await mkdirFusePath(raw, "/dir");
  await writeFuseFile(raw, "/file", bytes("a"));
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  try {
    await setattrFusePath(raw, "/dir", { mode: 0 });
    await assert.rejects(writeFuseFile(quota, "/file", bytes("b"), { flag: "a" }), { code: "EACCES" });
    await setattrFusePath(raw, "/dir", { mode: 0o755 });
    await writeFuseFile(quota, "/file", bytes("b"), { flag: "a" });
    assert.deepEqual(await readFuseFile(raw, "/file"), bytes("ab"));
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
