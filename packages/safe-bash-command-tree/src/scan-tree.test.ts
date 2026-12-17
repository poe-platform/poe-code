import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, type FuseFileSystem, type FuseStat } from "@poe-code/safe-fs/core";
import { mkdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { type CommandContext } from "safe-bash-contracts";
import { createTreeCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: readonly string[]) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = { command: "tree", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } };
  const result = await createTreeCommand().execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree/sub", { recursive: true });
  for (const path of ["a.txt", ".hidden", "sub/b.txt"]) await writeFuseFile(fs, `/tree/${path}`, new Uint8Array(3));
  await symlinkFusePath(fs, "a.txt", "/tree/link");
  const rows: { path: Uint8Array; type: FuseStat["type"]; attr: FuseStat }[] = [];
  for (const path of ["a.txt", ".hidden", "link", "sub", "sub/b.txt"]) {
    const attr = await statFusePath(fs, `/tree/${path}`, { followFinal: false });
    rows.push({ path: new TextEncoder().encode(path), type: attr.type, attr });
  }
  return { fs, rows };
}

test("tree uses one metadata scan and preserves filters, reports, depth and ordering", async () => {
  const f = await fixture();
  try {
    const commands = [["/tree"], ["-a", "/tree"], ["-J", "/tree"], ["-d", "/tree"], ["-r", "/tree"], ["-P", "*.txt", "/tree"], ["-I", "sub", "/tree"], ["-L1", "/tree"], ["--filelimit", "1", "/tree"]];
    const expected = [];
    for (const args of commands) expected.push(await run(f.fs, args));
    let scans = 0, listings = 0;
    const opendir = f.fs.opendir.bind(f.fs);
    f.fs.opendir = (...args) => { listings++; return opendir(...args); };
    Reflect.set(f.fs, "scanTree", async (_ino: unknown, _limit: number, depth: number, options: { stat?: boolean }) => {
      scans++; assert.equal(options.stat, true);
      return f.rows.filter(row => new TextDecoder().decode(row.path).split("/").length <= depth);
    });
    for (const [index, args] of commands.entries()) assert.deepEqual(await run(f.fs, args), expected[index]);
    assert.equal(scans, commands.length);
    assert.equal(listings, 0);
  } finally { await f.fs.destroy(); }
});

test("tree falls back at mount boundaries and for missing scan stats", async () => {
  const f = await fixture();
  try {
    const expected = await run(f.fs, ["/tree"]);
    let scans = 0;
    Reflect.set(f.fs, "scanTree", async () => {
      if (++scans > 1) throw new FsError("ENOTSUP");
      return [...f.rows.slice(0, 3), { path: new TextEncoder().encode("sub"), type: "directory", fallback: true }];
    });
    assert.deepEqual(await run(f.fs, ["/tree"]), expected);
    assert.equal(scans, 2);
    Reflect.set(f.fs, "scanTree", async () => f.rows.map(({ path, type }) => ({ path, type })));
    assert.deepEqual(await run(f.fs, ["/tree"]), expected);
  } finally { await f.fs.destroy(); }
});

test("tree retains native traversal for follow links and unsorted provider order", async () => {
  const f = await fixture();
  try {
    const commands = [["-l", "/tree"], ["-U", "/tree"]];
    const expected = [];
    for (const args of commands) expected.push(await run(f.fs, args));
    let scans = 0;
    Reflect.set(f.fs, "scanTree", async () => { scans++; return f.rows; });
    for (const [index, args] of commands.entries()) assert.deepEqual(await run(f.fs, args), expected[index]);
    assert.equal(scans, 0);
  } finally { await f.fs.destroy(); }
});
