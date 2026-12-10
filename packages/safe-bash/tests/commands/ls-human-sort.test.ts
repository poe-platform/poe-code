import { mkdirFusePath, setattrFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { CommandRegistry, FsError, type FuseStat } from "../../src/contracts/index.js";
import { createStandardCommands } from "../../src/commands/index.js";
import { Shell } from "../../src/shell/index.js";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";

import { fixture, run } from "./helpers.js";

function observeMetadata(context: TestContext, fs: FuseFileSystem, observe: (path: string, stat: FuseStat) => Promise<FuseStat> | FuseStat) {
  const lookup = fs.lookup;
  context.mock.method(fs, "lookup", async (...args: Parameters<FuseFileSystem["lookup"]>) => {
    const entry = await lookup(...args);
    const parent = new TextDecoder().decode((await fs.getpath!(args[0])).bytes());
    const path = `${parent === "/" ? "" : parent}/${new TextDecoder().decode(args[1])}`;
    try { return { ...entry, attr: await observe(path, entry.attr) }; }
    catch (error) { await fs.forget(entry.ino, 1); throw error; }
  });
}

async function sortableFixture() {
  const fs = await fixture({ "a-new-small": "x", "b-old-large": "123456789", "c-old-large": "123456789" });
  await setattrFusePath(fs, "/work/a-new-small", {atimeNs:BigInt(300)*1000000n,mtimeNs:BigInt(300)*1000000n});
  await setattrFusePath(fs, "/work/b-old-large", {atimeNs:BigInt(100)*1000000n,mtimeNs:BigInt(100)*1000000n});
  await setattrFusePath(fs, "/work/c-old-large", {atimeNs:BigInt(100)*1000000n,mtimeNs:BigInt(100)*1000000n});
  return fs;
}

for (const args of [["-lh"], ["-l", "--human-readable"]]) {
  for (const [size, expected] of [
    [0, "0"], [1, "1"], [1023, "1023"], [1024, "1.0K"], [1025, "1.1K"],
    [1536, "1.5K"], [10137, "9.9K"], [10138, "10K"], [10240, "10K"], [10241, "11K"],
    [1047552, "1023K"], [1047553, "1.0M"], [1048575, "1.0M"], [1048576, "1.0M"],
    [2 ** 30, "1.0G"], [2 ** 40, "1.0T"], [2 ** 50, "1.0P"], [Number.MAX_SAFE_INTEGER, "8.0P"], [9007199254740992n, "8.0P"],
  ] as const) test(`ls ${args.join(" ")} formats ${size} as ${expected}`, async context => {
    const fs = await fixture({ item: "" });
    await setattrFusePath(fs, "/work/item", {atimeNs:BigInt(0)*1000000n,mtimeNs:BigInt(0)*1000000n});
    observeMetadata(context, fs, async (path, stat) => ({ ...stat, size: BigInt(size) }));
    const result = await run("ls", [...args, "item"], { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `-rw-rw-rw- 1 0 0 ${expected} Jan  1  1970 item\n`);
  });
}

for (const flag of ["-h", "--human-readable"]) test(`ls ${flag} alone retains names-only output`, async () => {
  const result = await run("ls", [flag], { fs: await sortableFixture() });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "a-new-small\nb-old-large\nc-old-large\n");
});

for (const size of [NaN, Infinity, -1n, 1.5]) {
  test(`ls -lh refuses unrepresentable human size ${String(size)}`, async context => {
    const fs = await fixture({ item: "" });
    observeMetadata(context, fs, async (path, stat) => ({ ...stat, size: size as bigint }));
    const result = await run("ls", ["-lh", "item"], { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /size/u);
  });
}

for (const flag of ["-t", "--sort=time", "-S", "--sort=size"]) {
  for (const reverse of [false, true]) test(`ls ${flag}${reverse ? " -r" : ""} orders metadata with deterministic ties`, async () => {
    const names = flag === "-t" || flag === "--sort=time" ? ["a-new-small", "b-old-large", "c-old-large"] : ["b-old-large", "c-old-large", "a-new-small"];
    if (reverse) names.reverse();
    const args = [flag, ...(reverse ? ["-r"] : [])];
    const result = await run("ls", args, { fs: await sortableFixture() });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, names.join("\n") + "\n");
  });
}

for (const [args, expected] of [
  [["-tS"], "b-old-large\nc-old-large\na-new-small\n"],
  [["-St"], "a-new-small\nb-old-large\nc-old-large\n"],
  [["-tSt"], "a-new-small\nb-old-large\nc-old-large\n"],
  [["-StS"], "b-old-large\nc-old-large\na-new-small\n"],
  [["--sort=time", "-S"], "b-old-large\nc-old-large\na-new-small\n"],
  [["-S", "--sort=time"], "a-new-small\nb-old-large\nc-old-large\n"],
  [["--sort", "size"], "b-old-large\nc-old-large\na-new-small\n"],
  [["--sort=size", "--sort=time", "--reverse"], "c-old-large\nb-old-large\na-new-small\n"],
  [["-tr"], "c-old-large\nb-old-large\na-new-small\n"],
  [["-Sr"], "a-new-small\nc-old-large\nb-old-large\n"],
] as const) test(`ls last sort selector wins: ${args.join(" ")}`, async () => {
  const result = await run("ls", args, { fs: await sortableFixture() });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, expected);
});

test("ls sorts file operands rather than preserving caller order", async () => {
  const result = await run("ls", ["-S", "c-old-large", "a-new-small", "b-old-large"], { fs: await sortableFixture() });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "b-old-large\nc-old-large\na-new-small\n");
});

test("ls option scanning stops at --, including sort-looking filenames", async () => {
  const fs = await fixture({ "-t": "1", "-S": "12345" });
  const result = await run("ls", ["--sort=size", "--", "-t", "-S"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "-S\n-t\n");
});

for (const args of [["--sort"], ["--sort="], ["--sort=time=bad"], ["--human-readable=1"], ["-s"]]) {
  test(`ls rejects unsupported option ${args.join(" ")} before filesystem access`, async context => {
    const fs = await fixture();
    context.mock.method(fs, "lookup", async () => assert.fail("unexpected metadata access"));
    context.mock.method(fs, "getattr", async () => assert.fail("unexpected metadata access"));
    const result = await run("ls", args, { fs });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
  });
}

for (const flags of [["-t"], ["-tr"], ["-dt"]]) test(`ls groups operands and separates directory headers: ${flags.join(" ")}`, async () => {
  const fs = await fixture({ "a-dir/alpha": "", "b-dir/beta": "", "a-file": "", "b-file": "" });
  for (const [name, modified] of [["a-file", 100], ["b-file", 200], ["a-dir", 300], ["b-dir", 400]] as const) await setattrFusePath(fs, `/work/${name}`, {atimeNs:BigInt(modified)*1000000n,mtimeNs:BigInt(modified)*1000000n});
  const result = await run("ls", [...flags, "b-dir", "a-file", "a-dir", "b-file"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, flags[0] === "-dt" ? "b-dir\na-dir\nb-file\na-file\n" : flags[0] === "-tr"
    ? "a-file\nb-file\n\na-dir:\nalpha\n\nb-dir:\nbeta\n"
    : "b-file\na-file\n\nb-dir:\nbeta\n\na-dir:\nalpha\n");
});

test("ls preserves headers for multiple empty directories and suppresses them for one directory", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/work/alpha");
  await mkdirFusePath(fs, "/work/beta");
  for (const [args, expected] of [[["-S", "alpha"], ""], [["-S", "beta", "alpha"], "alpha:\n\nbeta:\n"]] as const) {
    const result = await run("ls", args, { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, expected);
  }
});

test("ls human formatting and metadata sorting compose without sorting rounded sizes", async () => {
  const fs = await fixture({ alpha: "x".repeat(1025), beta: "x".repeat(1026) });
  const result = await run("ls", ["-lhS"], { fs });
  assert.equal(result.exitCode, 0);
  const [total, ...rows] = result.stdout.trimEnd().split("\n");
  assert.equal(total, "total 8.0K");
  assert.deepEqual(rows.map(line => [line.split(" ")[4], line.split(" ").at(-1)]), [["1.1K", "beta"], ["1.1K", "alpha"]]);
});

for (const follow of [false, true]) test(`ls sorts links using ${follow ? "target" : "link"} metadata`, async context => {
  let clock = 1000;
  context.mock.method(Date, "now", () => clock);
  const fs = await fixture({ target: "x".repeat(2048), other: "x".repeat(100) });
  await setattrFusePath(fs, "/work/target", {atimeNs:BigInt(100)*1000000n,mtimeNs:BigInt(100)*1000000n});
  await setattrFusePath(fs, "/work/other", {atimeNs:BigInt(200)*1000000n,mtimeNs:BigInt(200)*1000000n});
  clock = 300;
  await symlinkFusePath(fs, "target", "/work/link");
  const size = await run("ls", ["-dS", ...(follow ? ["-L"] : []), "link", "other"], { fs });
  assert.equal(size.exitCode, 0);
  assert.equal(size.stdout, follow ? "link\nother\n" : "other\nlink\n");
  const time = await run("ls", ["-dt", ...(follow ? ["-L"] : []), "link", "other"], { fs });
  assert.equal(time.exitCode, 0);
  assert.equal(time.stdout, follow ? "other\nlink\n" : "link\nother\n");
  const human = await run("ls", ["-lh", ...(follow ? ["-L"] : []), "link"], { fs });
  assert.equal(human.exitCode, 0);
  assert.equal(human.stdout.split(" ")[4], follow ? "2.0K" : "6");
  assert.equal(human.stdout.includes(" -> target"), !follow);
});

for (const flag of ["-S", "-SF", "-Sd", "-Sl", "-SlL"]) test(`ls command-line directory link policy: ${flag}`, async () => {
  const fs = await fixture({ "target/child": "" });
  await symlinkFusePath(fs, "target", "/work/link");
  const result = await run("ls", [flag, "link"], { fs });
  assert.equal(result.exitCode, 0);
  if (flag === "-S") assert.equal(result.stdout, "child\n");
  else if (flag === "-SF") assert.equal(result.stdout, "link@\n");
  else if (flag === "-Sd") assert.equal(result.stdout, "link\n");
  else assert.match(result.stdout, flag === "-Sl" ? /link -> target\n$/u : /child\n$/u);
});

test("ls recursive metadata order reuses one observation per file", async context => {
  const fs = await fixture({ "root/child/leaf": "", "root/older": "" });
  await setattrFusePath(fs, "/work/root/child", {atimeNs:BigInt(200)*1000000n,mtimeNs:BigInt(200)*1000000n});
  await setattrFusePath(fs, "/work/root/older", {atimeNs:BigInt(100)*1000000n,mtimeNs:BigInt(100)*1000000n});
  const calls: string[] = [];
  observeMetadata(context, fs, async (path, stat) => { if (stat.type === "file") calls.push(path); return stat; });
  context.mock.method(fs, "readlink", async () => assert.fail("unexpected dereference"));
  const result = await run("ls", ["-tR", "root"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "root:\nchild\nolder\n\nroot/child:\nleaf\n");
  assert.deepEqual(calls.sort(), ["/work/root/child/leaf", "/work/root/older"]);
});

for (const [flags, directorySuffix, linkSuffix] of [
  [["-R"], "", ""], [["-Rp"], "/", ""], [["-R", "--file-type"], "/", "@"],
] as const) test(`ls ${flags.join(" ")} traverses directory entries without per-child stats`, async context => {
  const fs = await fixture({ "root/child/leaf": "", "root/file": "" });
  await symlinkFusePath(fs, "file", "/work/root/link");
  const calls: string[] = [];
  observeMetadata(context, fs, async (path, stat) => {
    calls.push(path);
    assert.equal(stat.type, "directory", "names-only listing must not request file metadata");
    return stat;
  });
  context.mock.method(fs, "readlink", async () => assert.fail("unexpected dereference"));
  const result = await run("ls", [...flags, "root"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, `root:\nchild${directorySuffix}\nfile\nlink${linkSuffix}\n\nroot/child:\nleaf\n`);
  assert.deepEqual([...new Set(calls)].sort(), ["/work", "/work/root", "/work/root/child"]);
});

test("ls ignores hidden entries before collecting sort metadata", async context => {
  const fs = await sortableFixture();
  await writeFuseFile(fs, "/work/.hidden", new Uint8Array());
  observeMetadata(context, fs, async (path, stat) => {
    assert.notEqual(path, "/work/.hidden");
    return stat;
  });
  assert.equal((await run("ls", ["-S"], { fs })).exitCode, 0);
});

for (const reason of [false, 0, "", null]) test(`ls preserves falsey cancellation after metadata: ${JSON.stringify(reason)}`, async context => {
  const fs = await sortableFixture();
  const controller = new AbortController();
  const calls: string[] = [];
  observeMetadata(context, fs, async (path, stat) => {
    calls.push(path);
    const result = stat;
    if (path === "/work/a-new-small") controller.abort(reason);
    return result;
  });
  let rejected = false;
  try { await run("ls", ["-S"], { fs, signal: controller.signal }); }
  catch (error) { rejected = true; assert.equal(error, reason); }
  assert.equal(rejected, true);
  assert.equal(calls.includes("/work/b-old-large"), false);
});

test("ls sorting yields to scheduled cancellation before rendering", async context => {
  const fs = await sortableFixture();
  const controller = new AbortController();
  observeMetadata(context, fs, async (path, stat) => {
    if (path === "/work/a-new-small") setImmediate(() => controller.abort(false));
    return stat;
  });
  let rejected = false;
  try { await run("ls", ["-S"], { fs, signal: controller.signal }); }
  catch (error) { rejected = true; assert.equal(error, false); }
  assert.equal(rejected, true);
});

test("ls preserves the directory-entry cap before collecting child metadata", async context => {
  const fs = await sortableFixture();
  const reads: string[] = [];
  observeMetadata(context, fs, async (path, stat) => { reads.push(path); return stat; });
  const direct = await run("true", [], { fs });
  const command = createStandardCommands({ maxDirectoryEntries: 1 }).find(definition => definition.name === "ls")!;
  const directResult = await command.execute({ ...direct.context, command: "ls", args: ["-S"] });
  assert.equal(directResult.exitCode, 1);
  assert.deepEqual(reads, ["/work", "/work", "/work"]);
  reads.length = 0;
  const shell = new Shell({ fs: fs, cwd: "/work", commands: new CommandRegistry(createStandardCommands({ maxDirectoryEntries: 1 })) });
  context.after(() => shell.dispose());
  const result = await shell.exec("ls -S");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EFBIG.*readdir/u);
  assert.equal(result.stdout, "");
  assert.ok(reads.length > 0);
  assert.ok(reads.every(path => path === "/work"), JSON.stringify(reads));
});

test("ls human sorting preserves shell output and invocation budgets", async context => {
  const fs = await sortableFixture();
  const shell = new Shell({ fs: fs, cwd: "/work", commands: new CommandRegistry(createStandardCommands()) });
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec("ls -lhS", { limits: { maxOutputBytes: 3 } }), { limit: "maxOutputBytes" });
  await assert.rejects(shell.exec("ls -S; ls -t", { limits: { maxCommands: 1 } }), { limit: "maxCommands" });
});

test("ls preserves root operand errors while rendering valid operands", async () => {
  const fs = await sortableFixture();
  const result = await run("ls", ["-S", "missing", "a-new-small"], { fs });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /ENOENT.*missing/u);
  assert.equal(result.stdout, "a-new-small\n");
});

test("ls retains errors from required child metadata and explicit dereferencing", async context => {
  const fs = await sortableFixture();
  observeMetadata(context, fs, async (path, stat) => {
    if (path === "/work/b-old-large") throw new FsError("EACCES", { path });
    return stat;
  });
  const result = await run("ls", ["-t"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EACCES/u);
  assert.equal(result.stdout, "");
  await symlinkFusePath(fs, "missing", "/work/dangling");
  const dangling = await run("ls", ["-SL", "dangling"], { fs });
  assert.equal(dangling.exitCode, 2);
  assert.match(dangling.stderr, /ENOENT/u);
});

test("ls includes synthetic dot entries in metadata sorting without changing -A semantics", async context => {
  const fs = await fixture({ file: "x", ".hidden": "x" });
  const sizes: Record<string, number> = { "/work": 10, "/": 20, "/work/.hidden": 30 };
  const getattr = fs.getattr;
  context.mock.method(fs, "getattr", async (...args: Parameters<FuseFileSystem["getattr"]>) => { const stat = await getattr(...args); return args[0] === fs.root ? { ...stat, size: 20n } : stat; });
  observeMetadata(context, fs, async (path, stat) => {
    return { ...stat, size: sizes[path] === undefined ? stat.size : BigInt(sizes[path]!) };
  });
  const all = await run("ls", ["-aS"], { fs });
  assert.equal(all.exitCode, 0);
  assert.equal(all.stdout, ".hidden\n..\n.\nfile\n");
  const almost = await run("ls", ["-ASr"], { fs });
  assert.equal(almost.exitCode, 0);
  assert.equal(almost.stdout, "file\n.hidden\n");
});

test("ls recursive sorting retains ancestor-cycle rejection", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/work/root");
  await symlinkFusePath(fs, ".", "/work/root/loop");
  const result = await run("ls", ["-SLR", "root"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ELOOP/u);
  assert.equal(result.stdout, "root:\nloop\n");
});

test("ls human file operands reuse their single metadata observation", async context => {
  const fs = await fixture({ item: "x" });
  let reads = 0;
  observeMetadata(context, fs, async (path, stat) => { if (path === "/work/item") reads++; return stat; });
  const result = await run("ls", ["-lhS", "item"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(reads, 1);
});

test("ls sorted rendering awaits sink backpressure before writing the next record", async context => {
  const fs = await sortableFixture();
  const shell = new Shell({ fs: fs, cwd: "/work", commands: new CommandRegistry(createStandardCommands()) });
  context.after(() => shell.dispose());
  let release!: () => void;
  let entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const firstWrite = new Promise<void>(resolve => { entered = resolve; });
  const writes: string[] = [];
  const execution = shell.exec("ls -S", { stdout: { async write(chunk) {
    writes.push(new TextDecoder().decode(chunk));
    if (writes.length === 1) { entered(); await blocked; }
  } } });
  try {
    await Promise.race([firstWrite, execution.then(() => assert.fail("execution settled without a blocked record"))]);
    assert.deepEqual(writes, ["b-old-large\n"]);
  } finally { release(); }
  assert.equal((await execution).exitCode, 0);
  assert.deepEqual(writes, ["b-old-large\n", "c-old-large\n", "a-new-small\n"]);
});

test("ls honors a pre-acquisition checkpoint cancellation without acquiring ancestors", async () => {
  const fs = await sortableFixture();
  const controller = new AbortController();
  const active: Set<unknown>[] = [];
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => {
    checkpoints++;
    assert.equal(active.length, 0, "this control must cancel before ancestor acquisition");
    controller.abort(false);
  });
  const add = Set.prototype.add;
  Set.prototype.add = function (value: unknown) {
    const result = add.call(this, value);
    if (value === "/work") active.push(this);
    return result;
  };
  try {
    await assert.rejects(run("ls", ["-tR", "/work"], { fs, signal: controller.signal }), error => Object.is(error, false));
    assert.equal(checkpoints, 1);
    assert.equal(active.length, 0);
  } finally { Set.prototype.add = add; }
});
