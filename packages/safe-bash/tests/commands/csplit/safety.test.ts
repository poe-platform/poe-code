import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/shell.js";
import { FsError, toByteSource, type CommandContext, type FuseFileSystem } from "../../../src/contracts/index.js";
import { bindFileOutputBudget } from "../../../src/contracts/filesystem-output.js";
import { createCsplitCommand, csplitCommands, type CsplitCommandsOptions } from "../../../src/commands/csplit/index.js";

async function fixture() {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/work");
  return fs;
}
async function run(fs: FuseFileSystem, args: string[], input = "a\nb\nc\n", options: CsplitCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createCsplitCommand(options).execute({
    command: "csplit", args, cwd: "/work", env: { LC_ALL: "C" }, fs,
    signal: new AbortController().signal, stdin: toByteSource(input),
    stdout: { async write(value) { stdout += new TextDecoder().decode(value); } },
    stderr: { async write(value) { stderr += new TextDecoder().decode(value); } }, ...overrides,
  });
  return { ...result, stdout, stderr };
}

test("buffered empty-file suppression reuses the name and prints only completed bytes", async () => {
  const fs = await fixture();
  assert.deepEqual(await run(fs.fuse!, ["-z", "-", "1"]), { exitCode: 0, stdout: "6\n", stderr: "" });
  assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name), ["xx00"]);
  assert.deepEqual(await fs.readFile("/work/xx00"), new TextEncoder().encode("a\nb\nc\n"));
});

test("buffered payload and retained line units reject before excess allocation", async () => {
  const fs = await fixture();
  const result = await run(fs.fuse!, ["-", "2"], "a\nb\n", { limits: { maxBufferedBytes: 600 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /buffered bytes limit exceeded/);
  assert.deepEqual(await fs.readdir("/work"), []);
});

test("fragmented input charges retained references before creating more fragments", async () => {
  const fs = await fixture();
  let reads = 0;
  const stdin = { async *[Symbol.asyncIterator]() {
    for (let index = 0; index < 10; index++) { reads++; yield Uint8Array.of(97); }
  } };
  const result = await run(fs.fuse!, ["-", "2"], "", { limits: { maxBufferedBytes: 600 } }, { stdin });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /buffered bytes limit exceeded/);
  assert.equal(reads, 3);
  assert.deepEqual(await fs.readdir("/work"), []);
});

test("retained output receipts remain charged until cleanup releases them", async () => {
  const fs = await fixture();
  const result = await run(fs.fuse!, ["-k", "-s", "-", "1", "{*}"], "a\n".repeat(50), { limits: { maxBufferedBytes: 78_000 } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /buffered bytes limit exceeded/);
  assert.ok((await fs.readdir("/work")).length < 50);
});

test("default error deletes preexisting outputs after truncation, not rollback", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/xx00", new TextEncoder().encode("previous"));
  const result = await run(fs.fuse!, ["-", "20"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "6\n");
  assert.deepEqual(await fs.readdir("/work"), []);
});

test("keep-files preserves a truncated partial output", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/xx00", new TextEncoder().encode("previous"));
  assert.equal((await run(fs.fuse!, ["-k", "-", "20"])).exitCode, 1);
  assert.deepEqual(await fs.readFile("/work/xx00"), new TextEncoder().encode("a\nb\nc\n"));
});

test("original empty-input numeric special case leaves its empty file", async () => {
  const fs = await fixture();
  assert.deepEqual(await run(fs.fuse!, ["-", "1"], ""), { exitCode: 1, stdout: "", stderr: "csplit: input disappeared\n" });
  assert.equal((await fs.readFile("/work/xx00")).length, 0);
});

test("actual raw binary input is neither repaired nor double charged", async () => {
  const fs = await fixture();
  let charged = 0;
  const registerCleanup: NonNullable<CommandContext["registerCleanup"]> = () => {};
  bindFileOutputBudget({ registerCleanup }, sink => ({ async write(value) { charged += value.length; await sink.write(value); } }));
  const result = await run(fs.fuse!, ["-", "2"], "", {}, { stdin: toByteSource(Uint8Array.of(0, 255, 10, 65, 10)), registerCleanup });
  assert.deepEqual(result, { exitCode: 0, stdout: "3\n2\n", stderr: "" });
  assert.equal(charged, 5);
  assert.deepEqual(await fs.readFile("/work/xx00"), Uint8Array.of(0, 255, 10));
  assert.deepEqual(await fs.readFile("/work/xx01"), Uint8Array.of(65, 10));
});

test("raw invalid UTF8 path does not alias replacement character path", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/�", new TextEncoder().encode("a\nb\n"));
  const shell = new Shell({ fs: fs.fuse!, cwd: "/work" }).use(csplitCommands());
  try {
    const result = await shell.exec("csplit $'\\xff' 2");
    assert.equal(result.exitCode, 1);
    assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name), ["�"]);
  } finally { await shell.dispose(); }
});

test("UTF8 BOM in an input filename is preserved rather than decoded away", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/\ufeffinput", new TextEncoder().encode("bom\nrest\n"));
  await fs.writeFile("/work/input", new TextEncoder().encode("plain\nother\n"));
  assert.deepEqual(await run(fs.fuse!, ["\ufeffinput", "2"]), { exitCode: 0, stdout: "4\n5\n", stderr: "" });
  assert.deepEqual(await fs.readFile("/work/xx00"), new TextEncoder().encode("bom\n"));
});

test("UTF8 BOM in a prefix remains part of output filenames", async () => {
  const fs = await fixture();
  assert.equal((await run(fs.fuse!, ["-f\ufeffpart", "-", "2"])).exitCode, 0);
  assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name).sort(), ["\ufeffpart00", "\ufeffpart01"]);
});

test("direct factory rejects unpaired UTF16 arguments without repairing a path", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/�", new TextEncoder().encode("a\nb\n"));
  assert.equal((await run(fs.fuse!, ["\ud800", "2"])).exitCode, 1);
  assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name), ["�"]);
});

test("actual shell output cancellation drains known output cleanup and recovers", async () => {
  const fs = await fixture();
  await fs.writeFile("/work/input", new TextEncoder().encode("a".repeat(131_072) + "\nlast\n"));
  const shell = new Shell({ fs: fs.fuse!, cwd: "/work", limits: { maxOutputBytes: 512 } }).use(csplitCommands());
  try {
    await assert.rejects(shell.exec("csplit input 2"), /maxOutputBytes/u);
    assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name), ["input"]);
    assert.equal((await shell.exec("true")).exitCode, 0);
  } finally { await shell.dispose(); }
});

for (const limits of [{ maxInputBytes: 2 }, { maxLines: 1 }, { maxLineBytes: 1 }, { maxBufferedBytes: 2 }, { maxOutputBytes: 1 }, { maxFiles: 1 }, { maxFileAttempts: 1 }, { maxWork: 4 }, { maxArgumentBytes: 1 }]) test(`bounded ${JSON.stringify(limits)}`, async () => {
  const fs = await fixture();
  assert.equal((await run(fs.fuse!, ["-", "2"], undefined, { limits })).exitCode, 1);
  assert.deepEqual(await fs.readdir("/work"), []);
});

function wrap(fs: FuseFileSystem, overrides: Partial<FuseFileSystem>): FuseFileSystem {
  return { ...fs, ...overrides };
}

for (const keep of [false, true]) test(`buffered interruption retains only committed bytes, keep=${keep}`, async () => {
  const fs = await fixture();
  const controller = new AbortController();
  const bytes = new TextEncoder().encode("a\n".repeat(35_000));
  const stdin = { async *[Symbol.asyncIterator]() { yield bytes; controller.abort(false); } };
  await assert.rejects(run(fs.fuse!, [...(keep ? ["-k"] : []), "-", "999999"], "", {}, { signal: controller.signal, stdin }), error => error === false);
  if (keep) assert.deepEqual(await fs.readFile("/work/xx00"), bytes.subarray(0, 65_536));
  else assert.deepEqual(await fs.readdir("/work"), []);
});

test("buffered tiny lines keep writes proportional to payload bytes", async () => {
  const fs = await fixture(), core = fs.fuse!;
  const input = "a\n".repeat(131_072);
  let writes = 0;
  const view = wrap(core, { async write(...args) {
    writes++; assert.ok(args[3].length <= 65536);
    return core.write!(...args);
  } });
  const result = await run(view, ["-", "2"], input);
  assert.deepEqual(result, { exitCode: 0, stdout: "2\n262142\n", stderr: "" });
  assert.equal(writes, 5);
  assert.deepEqual(await fs.readFile("/work/xx01"), new TextEncoder().encode(input.slice(2)));
});

for (const boundary of ["create", "write", "cleanup"] as const) test(`foreign replacement at retained ${boundary} is preserved`, async () => {
  const fs = await fixture(), core = fs.fuse!;
  const path = "/work/xx00";
  await fs.writeFile(path, new TextEncoder().encode("previous"));
  let replaced = false;
  const replace = async () => {
    if (replaced) return;
    replaced = true;
    await fs.rename(path, "/work/displaced");
    await fs.writeFile(path, new TextEncoder().encode("foreign"));
  };
  const view = wrap(core, {
    async create(...args) {
      if (boundary === "create") await replace();
      const receipt = await core.create!(...args);
      if (boundary !== "cleanup") return receipt;
      const owned = receipt.cleanup!;
      return { ...receipt, cleanup: { async remove() { await replace(); await owned.remove(); }, close: () => owned.close() } };
    },
    async write(...args) {
      if (boundary === "write") await replace();
      return core.write!(...args);
    },
  });
  await run(view, ["-", boundary === "cleanup" ? "20" : "2"]);
  assert.equal(replaced, true);
  assert.equal(new TextDecoder().decode(await fs.readFile(path)), "foreign");
});

for (const reason of [undefined, null, false, 0, ""]) test(`owned output cleans after falsey write refusal ${String(reason)}`, async () => {
  const fs = await fixture();
  const view = wrap(fs.fuse!, { async write() { throw reason; } });
  const result = await run(view, ["-", "2"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.deepEqual(await fs.readdir("/work"), []);
});

for (const reason of [null, false, 0, ""]) test(`committed creation retains cleanup after cancellation ${String(reason)}`, async () => {
  const fs = await fixture(), core = fs.fuse!;
  const controller = new AbortController();
  const view = wrap(core, { async create(...args) {
    const receipt = await core.create!(...args);
    controller.abort(reason);
    return receipt;
  } });
  await assert.rejects(run(view, ["-", "2"], undefined, {}, { signal: controller.signal }), error => Object.is(error, reason));
  assert.deepEqual(await fs.readdir("/work"), []);
});

test("keep-files retains an empty output after refused first write without printing its size", async () => {
  const fs = await fixture();
  const result = await run(wrap(fs.fuse!, { async write() { throw new FsError("ENOSPC"); } }), ["-k", "-", "2"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal((await fs.readFile("/work/xx00")).length, 0);
});

test("parent rename during output creation cannot redirect writes", async () => {
  const fs = await fixture(), core = fs.fuse!;
  await fs.mkdir("/work/parent"); await fs.mkdir("/outside");
  const view = wrap(core, { async create(...args) {
    await fs.rename("/work/parent", "/work/held");
    await fs.symlink("/outside", "/work/parent");
    return core.create!(...args);
  } });
  assert.equal((await run(view, ["-fparent/xx", "-", "2"])).exitCode, 1);
  assert.deepEqual(await fs.readdir("/outside"), []);
});

for (const link of ["symlink", "hardlink"] as const) test(`retained input rejects its ${link} output alias regardless of display metadata`, async () => {
  const fs = await fixture(), core = fs.fuse!;
  await fs.writeFile("/work/input", new TextEncoder().encode("a\nb\n"));
  if (link === "symlink") await fs.symlink("input", "/work/xx00");
  else await fs.link("/work/input", "/work/xx00");
  const view = wrap(core, { async lookup(...args) {
    const entry = await core.lookup(...args);
    return { ...entry, attr: { ...entry.attr, ino: 999n, dev: 999n } };
  } });
  assert.equal((await run(view, ["input", "2"])).exitCode, 1);
  assert.equal(new TextDecoder().decode(await fs.readFile("/work/input")), "a\nb\n");
});

test("bounded native input rejects an oversized backend read and releases the handle", async () => {
  const fs = await fixture(), core = fs.fuse!;
  await fs.writeFile("/work/input", new TextEncoder().encode("a\nb\n"));
  let releases = 0;
  const view = wrap(core, {
    async read(_ino, _fh, _position, size) { return new Uint8Array(size + 1); },
    async release(...args) { releases++; await core.release(...args); },
  });
  assert.equal((await run(view, ["input", "2"])).exitCode, 1);
  assert.ok(releases > 0);
  assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name), ["input"]);
});

test("acquisition that returns a handle after cancellation still retires it", async () => {
  const fs = await fixture(), core = fs.fuse!;
  await fs.writeFile("/work/input", new TextEncoder().encode("a\nb\n"));
  const controller = new AbortController();
  let releases = 0, reads = 0;
  const view = wrap(core, {
    async open(...args) { const fh = await core.open(...args); controller.abort(false); return fh; },
    async read(...args) { reads++; return core.read(...args); },
    async release(...args) { releases++; await core.release(...args); },
  });
  await assert.rejects(run(view, ["input", "2"], undefined, {}, { signal: controller.signal }), error => error === false);
  assert.equal(releases, 2);
  assert.equal(reads, 0);
  assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name), ["input"]);
});
