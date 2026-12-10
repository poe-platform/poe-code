import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { agentCommands, createMemoryFuseFileSystem, Shell, type CommandContext } from "../../src/index.js";


import { createUnzipCommand } from "../../src/commands/archive/unzip.js";
import type { ArchiveCommandsOptions } from "../../src/commands/archive/internal.js";

interface Member { name: string; body?: string | Uint8Array; mode?: number; method?: number; extra?: Uint8Array; crc?: number; flags?: number }

test("unzip double-quiet listings compose with awk and wc", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("echo hi > a; zip -q z.zip a; unzip -qq -l z.zip | awk '{print $1, $4}'; unzip -qql z.zip | wc -l");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "3 a\n1\n");
  } finally {
    await shell.dispose();
  }
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(members: readonly Member[], comment = ""): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const member of members) {
    const name = Buffer.from(member.name);
    const body = typeof member.body === "string" ? Buffer.from(member.body) : Buffer.from(member.body ?? []);
    const method = member.method ?? 0;
    const data = method === 8 ? deflateRawSync(body) : body;
    const extra = Buffer.from(member.extra ?? []);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(member.flags ?? 0, 6);
    local.writeUInt16LE((3 << 11) | (4 << 5) | 3, 10); local.writeUInt16LE((44 << 9) | (1 << 5) | 2, 12);
    local.writeUInt32LE(member.crc ?? crc32(body), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(extra.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(0x0314, 4); local.copy(central, 6, 4, 30);
    central.writeUInt32LE(((member.mode ?? (member.name.endsWith("/") ? 0o40755 : 0o100644)) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, extra, data); centrals.push(central, name, extra);
    offset += local.length + name.length + extra.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(members.length, 8); end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16); end.writeUInt16LE(Buffer.byteLength(comment), 20);
  return Buffer.concat([...locals, directory, end, Buffer.from(comment)]);
}

async function fixture(members: readonly Member[] = [{ name: "folder/" }, { name: "hello.txt", body: "hello\n" }, { name: "folder/data.txt", body: "data\n" }]) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work"); await writeFuseFile(fs, "/work/sample.zip", zip(members));
  return fs;
}

async function run(fs: FuseFileSystem, args: readonly string[], input = "", options: ArchiveCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = []; const stderr: Uint8Array[] = [];
  const context: CommandContext = {
    command: "unzip", args, fs: fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield Buffer.from(input); } },
    stdout: { async write(bytes) { stdout.push(Uint8Array.from(bytes)); } },
    stderr: { async write(bytes) { stderr.push(Uint8Array.from(bytes)); } }, ...overrides,
  };
  const result = await createUnzipCommand(options).execute(context);
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}



test("unzip Shell excludes multiple patterns and preserves case-sensitive defaults", async () => {
  const fs = await fixture([{ name: "a.txt", body: "a" }, { name: "b.log", body: "b" }, { name: "c.tmp", body: "c" }]);
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("unzip -q sample.zip -x '*.log' '*.tmp' -d out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/out/a.txt")).toString(), "a");
    await assert.rejects(statFusePath(fs, "/work/out/b.log"));
    await assert.rejects(statFusePath(fs, "/work/out/c.tmp"));
    const unmatched = await shell.exec("unzip -l sample.zip A.TXT");
    assert.equal(unmatched.exitCode, 11);
    assert.equal(unmatched.stderr, "");
  } finally { await shell.dispose(); }
});

test("unzip zipinfo names mode lists selected members without extracting or printing comments", async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/work/sample.zip", zip([{ name: "folder/" }, { name: "folder/a.txt", body: "a" }, { name: "b.bin", body: "b" }], "archive comment"));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("unzip -Z -1 sample.zip");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "folder/\nfolder/a.txt\nb.bin\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await run(fs, ["-Z1", "sample.zip", "*.txt"]), { exitCode: 0, stdout: "folder/a.txt\n", stderr: "" });
    await assert.rejects(statFusePath(fs, "/work/folder"));
  } finally { await shell.dispose(); }
});

test("unzip -n preserves existing files without reading overwrite answers", async () => {
  const fs = await fixture([{ name: "dir/keep", body: "replace" }, { name: "dir/new", body: "new" }]);
  await mkdirFusePath(fs, "/work/target"); await mkdirFusePath(fs, "/work/target/dir");
  await writeFuseFile(fs, "/work/target/dir/keep", Buffer.from("keep"));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("unzip -n sample.zip -d target");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/target/dir/keep")).toString(), "keep");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/target/dir/new")).toString(), "new");
  } finally { await shell.dispose(); }
});

test("unzip quiet extraction reproduces the reported Shell command", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/archive.zip", Buffer.from("UEsDBBQAAAAAAAAAIVhOgYhHBAAAAAQAAAAFAAAAaW5wdXRhYmMKUEsBAhQDFAAAAAAAAAAhWE6BiEcEAAAABAAAAAUAAAAAAAAAAAAAAIABAAAAAGlucHV0UEsFBgAAAAABAAEAMwAAACcAAAAAAA==", "base64"));
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("unzip -q archive.zip; cat input");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "abc\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

test("unzip real Shell accounts filesystem payload against output limit", async () => {
  const fs = await fixture([{ name: "file", body: "x".repeat(8192), method: 8 }]);
  const shell = new Shell({ fs: fs, cwd: "/work", limits: { maxOutputBytes: 1024 } });
  shell.use({ name: "test-unzip", setup(host) { host.commands.register(createUnzipCommand()); } });
  try {
    await assert.rejects(shell.exec("unzip sample.zip"), /maxOutputBytes/u);
    await assert.rejects(statFusePath(fs, "/work/file"));
    assert.equal((await shell.exec("unzip -l sample.zip")).exitCode, 0);
  } finally { await shell.dispose(); }
});

for (const operand of ["archive", "selection", "destination"]) test(`unzip Shell rejects invalid UTF-8 ${operand} without aliasing a replacement-character name`, async () => {
  const fs = await fixture([{ name: "\ufffd", body: "keep", flags: 0x800 }]);
  await renameFusePath(fs, "/work/sample.zip", "/work/\ufffd.zip");
  const shell = new Shell({ fs: fs, cwd: "/work" });
  shell.use({ name: "test-unzip", setup(host) { host.commands.register(createUnzipCommand()); } });
  try {
    const positive = await shell.exec("unzip -l '\ufffd.zip' '\ufffd'");
    assert.equal(positive.exitCode, 0, positive.stderr);
    assert.match(positive.stdout, /1 file\n$/u);
    const command = operand === "archive" ? "unzip -l $'\\xff.zip'"
      : operand === "selection" ? "unzip -l '\ufffd.zip' $'\\xff'"
        : "unzip '\ufffd.zip' -d $'\\xff'";
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 2, JSON.stringify(result));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /invalid UTF-8/u);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString("utf8")), ["\ufffd.zip"]);
    assert.equal((await shell.exec("unzip -l '\ufffd.zip' '\ufffd'")).exitCode, 0);
  } finally { await shell.dispose(); }
});

test("unzip actual Shell drains private input scratch after creation abort", async () => {
  const fs = await fixture([{ name: "file", body: "x".repeat(4096), method: 8 }]);
  await writeFuseFile(fs, "/work/file", Buffer.from("keep"));
  const archive = await readFuseFile(fs, "/work/sample.zip");
  const controller = new AbortController(), core = fs;
  const create = core.createAnonymous!.bind(core), release = core.release.bind(core);
  let acquired = 0, retired = 0;
  core.createAnonymous = async (...args) => {
    const receipt = await create(...args); acquired++;
    controller.abort(false); return receipt;
  };
  core.release = async (...args) => { retired++; return release(...args); };
  const shell = new Shell({ fs: core, cwd: "/work" });
  shell.use({ name: "test-unzip", setup(host) { host.commands.register(createUnzipCommand()); } });
  try {
    await assert.rejects(shell.exec("unzip -o sample.zip", { signal: controller.signal }), reason => reason === false);
    assert.equal(acquired, 1); assert.ok(retired >= acquired);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "keep");
    assert.deepEqual(await readFuseFile(fs, "/work/sample.zip"), archive);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["file", "sample.zip"]);
    core.createAnonymous = create;
    assert.equal((await shell.exec("unzip -l sample.zip")).exitCode, 0);
  } finally { await shell.dispose(); }
});

for (const replacement of [false, true]) test(`unzip native acquisition abort: ${replacement ? "preserves concurrent destination replacement" : "releases private scratch"}`, async () => {
  const fs = await fixture([{ name: "file", body: "hello" }]);
  await writeFuseFile(fs, "/work/file", Buffer.from("keep"));
  await writeFuseFile(fs, "/outside", Buffer.from("outside sentinel"), { mode: 0o604 });
  await setattrFusePath(fs, "/outside", {atimeNs:BigInt(946684800000)*1000000n,mtimeNs:BigInt(946684800000)*1000000n});
  const archive = await readFuseFile(fs, "/work/sample.zip");
  const outside = await statFusePath(fs, "/outside");
  const controller = new AbortController(), core = fs;
  const create = core.createAnonymous!.bind(core), release = core.release.bind(core);
  let allocation: Awaited<ReturnType<typeof create>> | undefined, retired = 0;
  core.createAnonymous = async (...args) => {
    const receipt = await create(...args);
    allocation = receipt;
    if (replacement) {
      await renameFusePath(fs, "/work/file", "/work/held-file");
      await symlinkFusePath(fs, "/outside", "/work/file");
    }
    controller.abort(false); return receipt;
  };
  core.release = async (...args) => {
    if (args[1] === allocation?.fh) retired++;
    return release(...args);
  };
  const shell = new Shell({ fs: core, cwd: "/work" });
  shell.use({ name: "test-unzip", setup(host) { host.commands.register(createUnzipCommand()); } });
  try {
    await assert.rejects(shell.exec("unzip -o sample.zip", { signal: controller.signal }), reason => reason === false);
    assert.ok(allocation); assert.equal(retired, 1);
    if (replacement) {
      assert.equal((await statFusePath(fs, "/work/file", {followFinal:false})).type, "symlink");
      assert.equal(await readlinkFusePath(fs, "/work/file"), "/outside");
    }
    assert.equal(Buffer.from(await readFuseFile(fs, replacement ? "/work/held-file" : "/work/file")).toString(), "keep");
    assert.deepEqual(await readFuseFile(fs, "/work/sample.zip"), archive);
    assert.equal(Buffer.from(await readFuseFile(fs, "/outside")).toString(), "outside sentinel");
    const after = await statFusePath(fs, "/outside");
    assert.equal(after.ino, outside.ino); assert.equal(after.mode, outside.mode); assert.equal(after.mtimeNs, outside.mtimeNs);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), replacement ? ["file", "held-file", "sample.zip"] : ["file", "sample.zip"]);
    core.createAnonymous = create;
    assert.equal((await shell.exec("unzip -l sample.zip")).exitCode, 0);
  } finally { await shell.dispose(); }
});
