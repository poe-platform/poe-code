import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, type FuseStat } from "@poe-code/safe-fs/core";
import { linkFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { metadata, run, seed } from "./test-helpers.js";

const bytes = (value: string) => new TextEncoder().encode(value);

async function fixture() {
  const backing = createMemoryFuseFileSystem();
  await seed(backing);
  await linkFusePath(backing, "/tree/a", "/tree/alias");
  await symlinkFusePath(backing, "a", "/tree/link");
  const fs = metadata(backing, stat => ({ ...stat, allocatedBytes: stat.type === "file" ? stat.size : 0n }));
  const rows: { path: Uint8Array; type: FuseStat["type"]; attr?: FuseStat; fallback?: boolean }[] = [];
  for (const path of ["a", "alias", "link", "sub", "sub/b"]) {
    const attr = await statFusePath(fs, `/tree/${path}`, { followFinal: false });
    rows.push({ path: bytes(path), type: attr.type, attr });
  }
  return { backing, fs, rows };
}

test("du consumes one metadata scan without per-directory listing and preserves accounting options", async () => {
  const f = await fixture();
  try {
    const commands = [["-s", "-B1", "/tree"], ["-ab", "/tree"], ["-abl", "/tree"], ["-b", "--exclude=sub", "/tree"], ["--inodes", "-s", "/tree"], ["-b", "--time", "--time-style=+%s", "/tree"]];
    const expected = [];
    for (const args of commands) expected.push(await run(args, {}, { fs: f.fs }));
    let scans = 0, listings = 0;
    const opendir = f.fs.opendir.bind(f.fs);
    f.fs.opendir = (...args) => { listings++; return opendir(...args); };
    Reflect.set(f.fs, "scanTree", async (_ino: unknown, maxEntries: number, maxDepth: number, options: { stat?: boolean }) => {
      scans++; assert.equal(maxEntries, 4096); assert.equal(maxDepth, Infinity); assert.equal(options.stat, true);
      return f.rows;
    });
    for (const [index, args] of commands.entries()) assert.deepEqual(await run(args, {}, { fs: f.fs }), expected[index]);
    assert.equal(scans, commands.length);
    assert.equal(listings, 0);
  } finally { await f.backing.destroy(); }
});

test("du resumes ordinary traversal at scan mount boundaries", async () => {
  const f = await fixture();
  try {
    const expected = await run(["-ab", "/tree"], {}, { fs: f.fs });
    let scans = 0;
    Reflect.set(f.fs, "scanTree", async () => {
      if (++scans > 1) throw new FsError("ENOTSUP");
      return [...f.rows.slice(0, 3), { path: bytes("sub"), type: "directory", fallback: true }];
    });
    assert.deepEqual(await run(["-ab", "/tree"], {}, { fs: f.fs }), expected);
    assert.equal(scans, 2);
  } finally { await f.backing.destroy(); }
});

test("du falls back before using incomplete scan metadata and keeps unknown allocation errors", async () => {
  const f = await fixture();
  try {
    const expected = await run(["-ab", "/tree"], {}, { fs: f.fs });
    for (const response of [f.rows.map(({ path, type }) => ({ path, type })), [...f.rows, f.rows[0]]]) {
      Reflect.set(f.fs, "scanTree", async () => response);
      assert.deepEqual(await run(["-ab", "/tree"], {}, { fs: f.fs }), expected);
    }
    Reflect.set(f.fs, "scanTree", async () => f.rows.map(row => ({ ...row, attr: { ...row.attr, allocatedBytes: undefined } })));
    const unknown = await run(["-s", "/tree"], {}, { fs: f.fs });
    assert.equal(unknown.exitCode, 1);
    assert.equal(unknown.stdout, "");
    assert.match(unknown.stderr, /allocated bytes unknown/u);
  } finally { await f.backing.destroy(); }
});

test("du avoids snapshots for dereferencing and preserves traversal limits", async () => {
  const f = await fixture();
  try {
    const expected = await run(["-Lb", "/tree"], {}, { fs: f.fs });
    let scans = 0;
    Reflect.set(f.fs, "scanTree", async () => { scans++; return f.rows; });
    assert.deepEqual(await run(["-Lb", "/tree"], {}, { fs: f.fs }), expected);
    assert.equal(scans, 0);
    const limited = await run(["-ab", "/tree"], { limits: { maxEntries: 2 } }, { fs: f.fs });
    assert.equal(limited.exitCode, 1);
    assert.match(limited.stderr, /entry limit/u);
  } finally { await f.backing.destroy(); }
});

test("du reports a failed scan and continues with subsequent operands", async () => {
  const f = await fixture();
  try {
    Reflect.set(f.fs, "scanTree", async () => { throw new FsError("EACCES"); });
    const result = await run(["-ab", "/tree", "/tree/a"], {}, { fs: f.fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "3\t/tree/a\n");
    assert.match(result.stderr, /permission denied/u);
  } finally { await f.backing.destroy(); }
});
