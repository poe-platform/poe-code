import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext, FuseFileSystem } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import type { ArchiveCommandsOptions } from "safe-bash-io-engine/commands/archive/internal";
import { createUnzipCommand } from "./index.js";
import { aesExtra } from "safe-bash-zip-engine/zip/aes";


interface Member { name: string; body?: string | Uint8Array; compressed?: Uint8Array; mode?: number; method?: number; extra?: Uint8Array; centralExtra?: Uint8Array; crc?: number; flags?: number; host?: number; internalAttributes?: number; version?: number }

test("unzip reads deflated members across bounded buffers and refuses checksum mismatches", async () => {
  for (const body of ["", "archive member\n".repeat(5000)]) {
    const fs = await fixture([{ name: "file", body, method: 8 }]);
    assert.equal((await run(fs, ["-p", "sample.zip", "file"])).stdout, body);
    assert.equal((await run(fs, ["-tqq", "sample.zip"])).exitCode, 0);
    await writeFuseFile(fs, "/work/sample.zip", zip([{ name: "file", body, method: 8, crc: 1 }]));
    assert.equal((await run(fs, ["-p", "sample.zip", "file"])).exitCode, 2);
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
  const locals: Uint8Array[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const member of members) {
    const name = Buffer.from(member.name);
    const body = typeof member.body === "string" ? Buffer.from(member.body) : Buffer.from(member.body ?? []);
    const method = member.method ?? 0;
    const data = member.compressed ?? (method === 8 ? deflateRawSync(body) : body);
    const extra = Buffer.from(member.extra ?? []);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(member.version ?? (method === 9 ? 21 : 20), 4); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(member.flags ?? 0, 6);
    local.writeUInt16LE((3 << 11) | (4 << 5) | 3, 10); local.writeUInt16LE((44 << 9) | (1 << 5) | 2, 12);
    local.writeUInt32LE(member.crc ?? crc32(body), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(extra.length, 28);
    const centralExtra = Buffer.from(member.centralExtra ?? extra);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(((member.host ?? 3) << 8) | 20, 4); central.writeUInt16LE(member.internalAttributes ?? 0, 36); local.copy(central, 6, 4, 30);
    central.writeUInt32LE(((member.mode ?? (member.name.endsWith("/") ? 0o40755 : 0o100644)) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    central.writeUInt16LE(centralExtra.length, 30);
    locals.push(local, name, extra, data); centrals.push(central, name, centralExtra);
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
    command: "unzip", args, fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield Buffer.from(input); } },
    stdout: { async write(bytes) { stdout.push(Uint8Array.from(bytes)); } },
    stderr: { async write(bytes) { stderr.push(Uint8Array.from(bytes)); } }, ...overrides,
  };
  const result = await createUnzipCommand(options).execute(context);
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

const heading = "Archive:  sample.zip\n";

for (const args of [["-l", "sample.zip"], ["-p", "sample.zip", "hello.txt"]]) test(`unzip reads without anonymous storage: ${args.join(" ")}`, async () => {
  const memory = await fixture(), core = memory;
  let scratch = 0;
  const fs: FuseFileSystem = { ...core,
    async getattr(...args) { return { ...await core.getattr(...args), anonymousFiles: false }; },
    async lookup(...args) { const entry = await core.lookup(...args); return { ...entry, attr: { ...entry.attr, anonymousFiles: false } }; },
    async createAnonymous() { scratch++; throw new Error("scratch is unavailable in this directory"); },
  };
  const result = await run(fs, args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(scratch, 0);
  assert.match(result.stdout, args[0] === "-l" ? /hello.txt/ : /hello/);
});

test("unzip reports a missing archive if it disappears after realpath", async () => {
  const memory = await fixture(), core = memory;
  let lookups = 0;
  const fs: FuseFileSystem = { ...core, async lookup(parent, name, options) {
    if (new TextDecoder().decode(name) === "sample.zip" && ++lookups === 3) await core.unlink!(parent, name);
    return core.lookup(parent, name, options);
  } };
  const result = await run(fs, ["-l", "sample.zip"]);
  assert.equal(result.exitCode, 9, result.stderr);
  assert.match(result.stderr, /cannot find or open/);
});

test("unzip releases per-member inode references during extraction", async () => {
  const memory = await fixture(Array.from({ length: 300 }, (_, index) => ({ name: `nested/file-${index}`, body: "x" })));
  const core = memory;
  let live = 0, peak = 0;
  const acquire = () => { peak = Math.max(peak, ++live); };
  const fs: FuseFileSystem = { ...core,
    async lookup(...args) { const result = await core.lookup(...args); acquire(); return result; },
    async mkdir(...args) { const result = await core.mkdir!(...args); acquire(); return result; },
    async createAnonymous(...args) { const result = await core.createAnonymous!(...args); acquire(); return result; },
    async publish(...args) { const result = await core.publish!(...args); acquire(); return result; },
    async forget(ino, count) { await core.forget(ino, count); live -= count; },
  };
  const result = await run(fs, ["-qq", "sample.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(live, 0);
  assert.ok(peak < 64, `retained inode reference high-water: ${peak}`);
  assert.equal((await readFuseDirectory(memory, "/work/nested")).length, 300);
});
for (const [selectors, summary] of [
  [[], "in compressed data of sample.zip."],
  [["-x", "release/installer"], "in sample.zip for the 4 files tested."],
  [["release/*", "-x", "release/installer"], "in sample.zip for the 4 files tested."],
  [["release/install-sh"], "in sample.zip for the 1 file tested."],
  [["release/*", "-x", "release/cmake/*", "release/installer", "release/"], "in sample.zip for the 1 file tested."],
  [["*"], "in sample.zip for the 5 files tested."],
] as const) {
  for (const mode of ["-t", "-tq", "-tqq"]) {
    test(`unzip ${mode} reports the tested subset for ${JSON.stringify(selectors)}`, async () => {
      const members = [
        { name: "release/" },
        { name: "release/install-sh", body: "install\n" },
        { name: "release/cmake/" },
        { name: "release/cmake/README.md", body: "readme\n" },
        { name: "release/installer", body: "install-sh", mode: 0o120777 },
      ];
      const args = [mode, "sample.zip", ...selectors];
      const result = await run((await fixture(members)), args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      if (mode === "-tqq") assert.equal(result.stdout, "");
      else assert.ok(result.stdout.endsWith(`No errors detected ${summary}\n`), result.stdout);
    });
  }
}

for (const [name, spaces] of [["hello.txt", 16], ["é.txt", 19], ["a".repeat(22), 3], ["a".repeat(25), 3]] as const) {
  test(`unzip -t matches native result spacing for ${name}`, async () => {
    const fs = await fixture([{ name, body: "hello\n" }]);
    if (name === "é.txt") await writeFuseFile(fs, "/work/sample.zip", await readFile(new URL("./fixtures/macos-utf8.zip", import.meta.url)));
    const expected = `${heading}    testing: ${name}${" ".repeat(spaces)}OK\nNo errors detected in compressed data of sample.zip.\n`;
    assert.deepEqual(await run(fs, ["-t", "sample.zip"]), { exitCode: 0, stdout: expected, stderr: "" });
    await assert.rejects(statFusePath(fs, `/work/${name}`));
  });
}

for (const [mode, entry] of [
  ["-l", "        3  11-04-2026 18:53   é.txt"],
  ["-v", "       3  Stored        3   0% 11-04-2026 18:53 da160e7d  é.txt"],
] as const) test(`unzip ${mode} matches native macOS listing dates`, async (t) => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Chicago";
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const fs = await fixture([]);
  await writeFuseFile(fs, "/work/sample.zip", await readFile(new URL("./fixtures/macos-utf8.zip", import.meta.url)));
  const result = await run(fs, [mode, "sample.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.split("\n")[3], entry);
  await assert.rejects(statFusePath(fs, "/work/é.txt"));
});

// macOS system Zip 3.0: printf 'ok\n' > é.txt; zip -q single.zip é.txt
// The filename is UTF-8, without bit 11 or a Unicode Path extra field.
test("unzip lists and extracts unflagged UTF-8 names from macOS zip", async () => {
  const fs = await fixture([]);
  await writeFuseFile(fs, "/work/sample.zip", await readFile(new URL("./fixtures/macos-utf8.zip", import.meta.url)));
  assert.deepEqual(await run(fs, ["-Z1", "sample.zip"]), { exitCode: 0, stdout: "é.txt\n", stderr: "" });
  assert.deepEqual(await run(fs, ["-oq", "sample.zip", "-d", "dest"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/dest/é.txt")), "ok\n");
  await assert.rejects(statFusePath(fs, "/work/dest/├⌐.txt"));
});

const listing = "  Length      Date    Time    Name\n---------  ---------- -----   ----\n";
const footer = "---------                     -------\n";
const prompt = (name: string) => `replace ${name}? [y]es, [n]o, [A]ll, [N]one, [r]ename: `;

function wrapped(fs: FuseFileSystem, overrides: { [Key in keyof FuseFileSystem]?: FuseFileSystem[Key] | undefined }): FuseFileSystem {
  return new Proxy(fs, { get(target, property) {
    if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property);
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

for (const mode of ["-o", "-t", "-l", "-Z1", "-p", "-c"]) test(`unzip stops at the first matching inclusion in ${mode}`, async () => {
  const fs = await fixture([{ name: "a.txt", body: "hello" }]);
  const result = await run(fs, [mode, "sample.zip", "*.txt", "a.txt"]);
  assert.equal(result.exitCode, mode === "-l" || mode === "-Z1" ? 0 : 11);
  assert.equal(result.stderr, mode === "-l" || mode === "-t" ? "" : "caution: filename not matched:  a.txt\n");
});

for (const quiet of ["", "-q", "-qq"]) test(`unzip -c streams binary payloads with headers at quiet level ${quiet}`, async () => {
  const fs = await fixture([{ name: "a.txt", body: "hello" }, { name: "b.txt", body: "secret" }]);
  const result = await run(fs, ["-c", ...(quiet ? [quiet] : []), "sample.zip", "-x", "b.txt"]);
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: quiet ? "hello" : heading + " extracting: a.txt                   \nhello\n" });
  await assert.rejects(statFusePath(fs, "/work/a.txt"));
  await assert.rejects(statFusePath(fs, "/work/b.txt"));
});

for (const mode of ["-cqp", "-pc", "-cp"]) test(`unzip ${mode} preserves raw stdout bytes without headers`, async () => {
  const body = Uint8Array.of(0, 255, 10);
  const fs = await fixture([{ name: "binary", body, method: 8 }]);
  const chunks: Uint8Array[] = [];
  const result = await run(fs, [mode, "sample.zip"], "", {}, { stdout: { async write(bytes) { chunks.push(Uint8Array.from(bytes)); } } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(body));
  await assert.rejects(statFusePath(fs, "/work/binary"));
});

test("unzip -c includes deflate headers and the archive comment", async () => {
  const fs = await fixture([]);
  await writeFuseFile(fs, "/work/sample.zip", zip([{ name: "binary", body: "hello", method: 8 }], "comment"));
  const result = await run(fs, ["-c", "sample.zip"]);
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: heading + "comment\n  inflating: binary                  \nhello\n" });
});

for (const patterns of [["a.txt", "missing.txt"], ["missing.txt"]]) test(`unzip -t reports an error summary for unmatched patterns ${patterns}`, async () => {
  const fs = await fixture([{ name: "a.txt", body: "hello" }]);
  const result = await run(fs, ["-t", "sample.zip", ...patterns]);
  assert.equal(result.exitCode, 11);
  const warning = "caution: filename not matched:  missing.txt\n";
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, heading
    + (patterns.length === 2 ? "    testing: a.txt                    OK\n" : "")
    + warning + "At least one error was detected in sample.zip.\n");
  const quiet = await run(fs, ["-tqq", "sample.zip", ...patterns]);
  assert.deepEqual(quiet, { exitCode: 11, stdout: warning, stderr: "" });
});

for (const mode of ["-l", "-v", "-t", "-p", "-Z1", "-oq"]) test(`unzip exclusions and case-insensitive matching in ${mode}`, async () => {
  const fs = await fixture([{ name: "src/a.txt", body: "hello" }, { name: "src/private/b.txt", body: "secret" }]);
  const result = await run(fs, [mode, "-C", "sample.zip", "SRC/*", "-x", "SRC/PRIVATE/*", "-d", "out"].filter(arg => mode === "-oq" || arg !== "-d" && arg !== "out"));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(!result.stdout.includes("secret") && !result.stdout.includes("src/private/b.txt"));
  if (mode === "-oq") {
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/out/src/a.txt")).toString(), "hello");
    await assert.rejects(statFusePath(fs, "/work/out/src/private"));
  }
});

for (const mode of ["-l", "-v", "-Z1", "-p"]) {
  for (const patterns of [["hello.txt", "missing.txt"], ["missing.txt"]]) test(`unzip ${mode} handles unmatched patterns ${patterns}`, async () => {
    const result = await run((await fixture()), [mode, "sample.zip", ...patterns]);
    const selected = patterns.length === 2;
    assert.equal(result.exitCode, selected && mode !== "-p" ? 0 : 11);
    assert.equal(result.stderr, mode === "-l" || mode === "-v" ? "" : "caution: filename not matched:  missing.txt\n");
    if (mode === "-Z1") assert.equal(result.stdout, selected ? "hello.txt\n" : "");
    else if (mode === "-p") assert.equal(result.stdout, selected ? "hello\n" : "");
    else assert.ok(result.stdout.endsWith(`${selected ? 1 : 0} file${selected ? "" : "s"}\n`));
  });
}

test("unzip verbose listing reports method, compressed size and CRC without extracting", async () => {
  const fs = await fixture([{ name: "a.txt", body: "hello" }]);
  const result = await run(fs, ["-v", "sample.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("CRC-32") && result.stdout.includes("Stored") && result.stdout.includes("3610a686"));
  await assert.rejects(statFusePath(fs, "/work/a.txt"));
});

for (const mode of ["-u", "-f"]) test(`unzip ${mode} extracts only newer existing files and handles missing members`, async () => {
  const fs = await fixture([{ name: "old", body: "archive" }, { name: "new", body: "archive" }, { name: "equal", body: "archive" }, { name: "missing", body: "archive" }]);
  for (const name of ["old", "new", "equal"]) await writeFuseFile(fs, `/work/${name}`, Buffer.from("keep"));
  const archived = new Date(2024, 0, 2, 3, 4, 6).getTime();
  await setattrFusePath(fs, "/work/old", { atimeNs: BigInt(archived - 4000) * 1_000_000n, mtimeNs: BigInt(archived - 4000) * 1_000_000n });
  await setattrFusePath(fs, "/work/new", { atimeNs: BigInt(archived + 4000) * 1_000_000n, mtimeNs: BigInt(archived + 4000) * 1_000_000n });
  await setattrFusePath(fs, "/work/equal", { atimeNs: BigInt(archived) * 1_000_000n, mtimeNs: BigInt(archived) * 1_000_000n });
  const result = await run(fs, [mode, "-oq", "sample.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/old")).toString(), "archive");
  for (const name of ["new", "equal"]) assert.equal(Buffer.from(await readFuseFile(fs, `/work/${name}`)).toString(), "keep");
  if (mode === "-u") assert.equal(Buffer.from(await readFuseFile(fs, "/work/missing")).toString(), "archive");
  else await assert.rejects(statFusePath(fs, "/work/missing"));
});

for (const mode of ["-u", "-f"]) for (const extended of [false, true]) {
  test(`unzip ${mode} compares ${extended ? "extended" : "DOS"} timestamps at their stored precision`, async () => {
    const archived = new Date(2024, 0, 2, 3, 4, 6).getTime();
    const extra = Buffer.alloc(9);
    extra.writeUInt16LE(0x5455, 0); extra.writeUInt16LE(5, 2); extra[4] = 1;
    extra.writeUInt32LE(archived / 1000, 5);
    for (const offset of [-3000, -2000, -1000, -1, 0, 1000, 2000]) {
      const fs = await fixture([{ name: "a.txt", body: "archive", ...(extended ? { extra } : {}) }]);
      await writeFuseFile(fs, "/work/a.txt", Buffer.from("keep"));
      await setattrFusePath(fs, "/work/a.txt", { atimeNs: BigInt(archived + offset) * 1_000_000n, mtimeNs: BigInt(archived + offset) * 1_000_000n });
      const result = await run(fs, [mode, "-oq", "sample.zip"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/a.txt")).toString(),
        offset < (extended ? 0 : -1000) ? "archive" : "keep", `offset ${offset}`);
    }
  });
}

for (const mode of ["-u", "-f"]) test(`unzip ${mode} floors negative extended timestamps when comparing files`, async () => {
  for (const stamp of [-2147483648, -1, 0, 2147483647]) {
    const extra = Buffer.alloc(9);
    extra.writeUInt16LE(0x5455, 0); extra.writeUInt16LE(5, 2); extra[4] = 1;
    extra.writeInt32LE(stamp, 5);
    for (const offset of [-1000000000n, -1000000n, -1n, 0n, 1000000000n]) {
      const fs = await fixture([{ name: "a.txt", body: "archive", extra }]);
      await writeFuseFile(fs, "/work/a.txt", Buffer.from("keep"));
      const mtimeNs = BigInt(stamp) * 1000000000n + offset;
      await setattrFusePath(fs, "/work/a.txt", { atimeNs: mtimeNs, mtimeNs });
      const result = await run(fs, [mode, "-oq", "sample.zip"]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/a.txt")).toString(),
        offset < 0n ? "archive" : "keep", `${stamp}: ${offset}`);
    }
  }
});

for (const archiveComment of ["", "hello\r\nworld\u001b!", "hello\0hidden"]) test(`unzip -z displays only archive comment ${JSON.stringify(archiveComment)}`, async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/work/sample.zip", zip([{ name: "hello.txt", body: "hello", crc: 0 }], archiveComment));
  const expected = archiveComment ? archiveComment.startsWith("hello\0") ? "hello\n" : "hello\nworld^[!\n" : "";
  assert.deepEqual(await run(fs, ["-z", "sample.zip"]), { exitCode: 0, stdout: heading + expected, stderr: "" });
  assert.deepEqual(await run(fs, ["-qz", "sample.zip"]), { exitCode: 0, stdout: expected, stderr: "" });
  await assert.rejects(statFusePath(fs, "/work/hello.txt"));
});

test("unzip inspection modes enforce limits and report unmatched names", async () => {
  const fs = await fixture();
  const unmatched = await run(fs, ["-Z1", "sample.zip", "absent"]);
  assert.deepEqual(unmatched, { exitCode: 11, stdout: "", stderr: "caution: filename not matched:  absent\n" });
  const limited = await run(fs, ["-Z1", "sample.zip"], "", { limits: { maxTextBytes: 3 } });
  assert.equal(limited.exitCode, 2);
  assert.match(limited.stderr, /text output limit exceeded/);
  for (const args of [["-1"], ["-Z1p"], ["-zt"]]) {
    assert.equal((await run(fs, [...args, "sample.zip"])).exitCode, 10);
  }
  assert.equal((await run(fs, ["-z", "missing.zip"])).exitCode, 9);
});

test("unzip -j skips directory entries and selects original member names", async () => {
  const fs = await fixture([{ name: "dir/" }, { name: "dir/file", body: "data" }, { name: "other/file", body: "other" }]);
  const result = await run(fs, ["-j", "sample.zip", "dir/*", "-d", "target"]);
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: heading + " extracting: target/file             \n" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/target/file")).toString(), "data");
  assert.deepEqual((await readFuseDirectory(fs, "/work/target")).map(entry => new TextDecoder().decode(entry.name)), ["file"]);
});

for (const flags of ["-n", "-no", "-on"]) test(`unzip ${flags} never consumes overwrite input`, async () => {
  const fs = await fixture([{ name: "file", body: "replace" }]);
  await writeFuseFile(fs, "/work/file", Buffer.from("keep"));
  let reads = 0;
  const stdin = { async *[Symbol.asyncIterator]() { reads++; yield Buffer.from("y\n"); } };
  assert.deepEqual(await run(fs, [flags, "sample.zip"], "", {}, { stdin }), {
    exitCode: 0, stdout: heading, stderr: flags === "-n" ? "" : "caution:  both -n and -o specified; ignoring -o\n",
  });
  assert.equal(reads, 0, "overwrite input consumed");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "keep");
});

for (const { args, env = {}, conflict, overwrite = false } of [
  { args: ["-no"], conflict: true },
  { args: ["-on"], conflict: true },
  { args: ["-nono"], conflict: true },
  { args: ["-n"], conflict: false },
  { args: ["-o"], conflict: false, overwrite: true },
  { args: ["-no", "--o"], conflict: false },
  { args: ["-on", "--n"], conflict: false, overwrite: true },
  { args: ["-o"], env: { UNZIP: "-n" }, conflict: true },
  { args: ["-n"], env: { UNZIPOPT: "-o" }, conflict: true },
  { args: ["--o"], env: { UNZIP: "-no" }, conflict: false },
  { args: ["--n"], env: { UNZIPOPT: "-no" }, conflict: false, overwrite: true },
  { args: ["--o", "-o"], env: { UNZIP: "-no" }, conflict: true },
  { args: [], env: { UNZIP: "-n", UNZIPOPT: "-o" }, conflict: false },
]) test(`unzip warns only for effective overwrite conflicts in quiet mode: ${JSON.stringify({ args, env })}`, async () => {
  const fs = await fixture([{ name: "file", body: "new" }, { name: "added", body: "added" }]);
  await writeFuseFile(fs, "/work/file", Buffer.from("old"));
  await writeFuseFile(fs, "/work/second.zip", zip([{ name: "second", body: "second" }]));
  assert.deepEqual(await run(fs, [...args, "-qq", "s*.zip"], "", {}, { env }), {
    exitCode: 0, stdout: "", stderr: conflict ? "caution:  both -n and -o specified; ignoring -o\n" : "",
  });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), overwrite ? "new" : "old");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/added")).toString(), "added");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/second")).toString(), "second");
});

test("unzip -j validates symlink targets relative to the flattened destination", async () => {
  const fs = await fixture([{ name: "dir/link", body: "../file", mode: 0o120777 }]);
  assert.equal((await run(fs, ["-j", "sample.zip"])).exitCode, 2);
  await assert.rejects(statFusePath(fs, "/work/link", { followFinal: false }));
});

for (const policy of ["-jn", "-jo"]) test(`unzip ${policy} applies overwrite policy to flattened collisions`, async () => {
  const fs = await fixture([{ name: "a/file", body: "first" }, { name: "b/file", body: "second" }]);
  const result = await run(fs, [policy, "sample.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), policy === "-jn" ? "first" : "second");
});

for (const name of ["../escape", "/escape", "folder/../../escape"]) test(`unzip -j retains member safety for ${name}`, async () => {
  const fs = await fixture([{ name, body: "bad" }]);
  const result = await run(fs, ["-j", "sample.zip"]);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, "unzip: ZIP unsafe traversal or absolute path\n");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["sample.zip"]);
});

test("unzip -jn retains flattened destination and input archive safety", async () => {
  const fs = await fixture([{ name: "dir/sample.zip", body: "bad" }]);
  const before = await readFuseFile(fs, "/work/sample.zip");
  assert.ok((await run(fs, ["-jn", "sample.zip"])).stderr.includes("overwrite input archive"));
  assert.deepEqual(await readFuseFile(fs, "/work/sample.zip"), before);
  await writeFuseFile(fs, "/work/sample.zip", zip([{ name: "dir/link", body: "bad" }]));
  await writeFuseFile(fs, "/outside", Buffer.from("keep")); await symlinkFusePath(fs, "/outside", "/work/link");
  assert.ok((await run(fs, ["-jn", "sample.zip"])).stderr.includes("unsafe non-regular destination"));
  assert.equal(Buffer.from(await readFuseFile(fs, "/outside")).toString(), "keep");
});

test("unzip listing includes exact padding and totals", async () => {
  assert.deepEqual(await run((await fixture()), ["-l", "sample.zip"]), { exitCode: 0, stderr: "", stdout: heading + listing
    + "        0  01-02-2024 03:04   folder/\n        6  01-02-2024 03:04   hello.txt\n        5  01-02-2024 03:04   folder/data.txt\n"
    + footer + "       11                     3 files\n" });
});

test("unzip native extraction and extension fallback", async () => {
  const fs = await fixture();
  assert.deepEqual(await run(fs, ["sample"]), { exitCode: 0, stderr: "", stdout: heading + "   creating: folder/\n extracting: hello.txt               \n extracting: folder/data.txt         \n" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/hello.txt")).toString(), "hello\n");
});

for (const quiet of ["-q", "-qq"]) test(`unzip ${quiet} suppresses extraction progress and archive comments`, async () => {
  const fs = await fixture();
  await writeFuseFile(fs, "/work/sample.zip", zip([
    { name: "folder/" },
    { name: "folder/stored", body: "stored" },
    { name: "folder/deflated", body: "deflated", method: 8 },
    { name: "folder/link", body: "stored", mode: 0o120777 },
  ], "archive comment"));
  assert.deepEqual(await run(fs, [quiet, "-o", "sample.zip", "-d", "dest"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dest/folder/stored")).toString(), "stored");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dest/folder/deflated")).toString(), "deflated");
  assert.equal(await readlinkFusePath(fs, "/work/dest/folder/link"), "stored");
});

test("unzip quiet extraction retains overwrite prompts and diagnostics", async () => {
  const fs = await fixture([{ name: "hello.txt", body: "hello\n" }]);
  await writeFuseFile(fs, "/work/hello.txt", Buffer.from("keep"));
  assert.deepEqual(await run(fs, ["-q", "sample.zip"], "n\n"), { exitCode: 0, stdout: "", stderr: prompt("hello.txt") });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/hello.txt")).toString(), "keep");
  assert.deepEqual(await run(fs, ["-qq", "sample.zip", "absent"]), { exitCode: 11, stdout: "", stderr: "caution: filename not matched:  absent\n" });
  assert.deepEqual(await run(fs, ["-q", "missing"]), { exitCode: 9, stdout: "", stderr: "unzip:  cannot find or open missing, missing.zip or missing.ZIP.\n" });
});

test("unzip -d destination and -o are honored on either side of archive", async () => {
  const fs = await fixture();
  const result = await run(fs, ["sample.zip", "-od", "dest"]);
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: heading + "   creating: dest/folder/\n extracting: dest/hello.txt          \n extracting: dest/folder/data.txt    \n" });
  assert.equal((await run(fs, ["-o", "sample.zip", "-d", "dest"])).stderr, "");
});

test("unzip pattern selection and unmatched statuses follow native", async () => {
  const fs = await fixture();
  assert.deepEqual(await run(fs, ["-l", "sample.zip", "absent"]), { exitCode: 11, stderr: "", stdout: heading + listing + footer + "        0                     0 files\n" });
  assert.deepEqual(await run(fs, ["sample.zip", "absent"]), { exitCode: 11, stderr: "caution: filename not matched:  absent\n", stdout: heading });
  assert.deepEqual(await run(fs, ["-l", "sample.zip", "*.txt"]), { exitCode: 0, stderr: "", stdout: heading + listing + "        6  01-02-2024 03:04   hello.txt\n        5  01-02-2024 03:04   folder/data.txt\n" + footer + "       11                     2 files\n" });
});

test("unzip overwrite EOF is a warning and skips subsequent existing files", async () => {
  const fs = await fixture(); await run(fs, ["sample.zip"]);
  assert.deepEqual(await run(fs, ["sample.zip"]), { exitCode: 1, stdout: heading, stderr: prompt("hello.txt") + ' NULL\n(EOF or read error, treating as "[N]one" ...)\n' });
});

test("unzip overwrite invalid response, yes and None match native", async () => {
  const fs = await fixture(); await run(fs, ["sample.zip"]);
  assert.deepEqual(await run(fs, ["sample.zip"], "bad\ny\nN\n"), { exitCode: 0, stdout: heading + " extracting: hello.txt               \n", stderr: prompt("hello.txt") + "error:  invalid response [bad]\n" + prompt("hello.txt") + prompt("folder/data.txt") });
});

test("unzip missing archive reports all three exact native alternatives", async () => {
  assert.deepEqual(await run((await fixture()), ["missing"]), { exitCode: 9, stdout: "", stderr: "unzip:  cannot find or open missing, missing.zip or missing.ZIP.\n" });
});

for (const name of ["../escape", "/escape", "folder/../../escape"]) test(`unzip rejects unsafe member ${name}`, async () => {
  const fs = await fixture([{ name, body: "bad" }]);
  assert.equal((await run(fs, ["sample.zip"])).exitCode, 2);
  await assert.rejects(statFusePath(fs, "/escape"));
});

test("unzip rejects destination symlinks before resolving dot-dot", async () => {
  const fs = await fixture(); await mkdirFusePath(fs, "/outside"); await symlinkFusePath(fs, "/outside", "/work/link");
  for (const destination of ["link", "link/../dest"]) assert.equal((await run(fs, ["sample.zip", "-d", destination])).exitCode, 2);
  assert.deepEqual(await readFuseDirectory(fs, "/outside"), []);
});

test("unzip does not follow an existing member symlink or create special entries", async () => {
  const fs = await fixture([{ name: "hello.txt", body: "bad" }]);
  await writeFuseFile(fs, "/outside", Buffer.from("keep")); await symlinkFusePath(fs, "/outside", "/work/hello.txt");
  assert.equal((await run(fs, ["-o", "sample.zip"])).exitCode, 2);
  assert.equal(Buffer.from(await readFuseFile(fs, "/outside")).toString(), "keep");
  assert.equal((await run((await fixture([{ name: "device", mode: 0o20644 }])), ["sample.zip"])).exitCode, 2);
});

test("unzip extracts pipe-mode payloads as regular files", async () => {
  const fs = await fixture([{ name: "fifo", body: "payload", mode: 0o10644 }]);
  const result = await run(fs, ["sample.zip"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/fifo")).type, "file");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/fifo")).toString(), "payload");
});

test("unzip charges actual decoded bytes exactly once before publication", async () => {
  const fs = await fixture([{ name: "file", body: "x".repeat(8192), method: 8 }]);
  let charged = 0;
  const registerCleanup: NonNullable<CommandContext["registerCleanup"]> = () => {};
  bindFileOutputBudget({ registerCleanup }, sink => ({ async write(bytes) { charged += bytes.length; await sink.write(bytes); } }));
  const errors: unknown[] = [];
  const result = await run(fs, ["sample.zip"], "", {}, { registerCleanup, onInternalError(error) { errors.push(error); } });
  assert.deepEqual(errors, []);
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert.equal(charged, 8192);
});

test("unzip charge rejection and bad CRC preserve preexisting file", async () => {
  const fs = await fixture([{ name: "file", body: "x".repeat(8192), method: 8 }]); await writeFuseFile(fs, "/work/file", Buffer.from("keep"));
  const registerCleanup: NonNullable<CommandContext["registerCleanup"]> = () => {};
  bindFileOutputBudget({ registerCleanup }, () => ({ async write() { throw undefined; } }));
  assert.equal((await run(fs, ["-o", "sample.zip"], "", {}, { registerCleanup })).exitCode, 2);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "keep");
  await writeFuseFile(fs, "/work/sample.zip", zip([{ name: "file", body: "bad", crc: 0 }]));
  assert.notEqual((await run(fs, ["-o", "sample.zip"])).exitCode, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "keep");
});

test("unzip bounds arguments, patterns, members, payload and stdout", async () => {
  for (const limits of [{ maxArgumentBytes: 3 }, { maxPatternSteps: 1 }, { maxMembers: 1 }, { maxEntryBytes: 1 }, { maxTotalBytes: 1 }, { maxTextBytes: 1 }]) {
    const result = await run((await fixture()), ["sample.zip", "*.txt"], "", { limits });
    assert.equal(result.exitCode, 2, JSON.stringify({ limits, result }));
  }
});

test("unzip empty archive warning precedes any listing", async () => {
  for (const args of [["sample.zip"], ["-l", "sample.zip"]]) {
    assert.deepEqual(await run((await fixture([])), args), { exitCode: 1, stdout: heading, stderr: "warning [sample.zip]:  zipfile is empty\n" });
  }
});

test("unzip partial unmatched extraction exits 11", async () => {
  const fs = await fixture([{ name: "file", body: "a" }]);
  assert.deepEqual(await run(fs, ["sample.zip", "file", "absent"]), { exitCode: 11, stdout: heading + " extracting: file                    \n", stderr: "caution: filename not matched:  absent\n" });
});

test("unzip nine-byte prompt reads and ENTER display match native", async () => {
  const fs = await fixture([{ name: "file", body: "a" }]); await run(fs, ["sample.zip"]);
  assert.deepEqual(await run(fs, ["sample.zip"], "123456789y\n"), { exitCode: 0, stdout: heading + " extracting: file                    \n", stderr: prompt("file") + "error:  invalid response [123456789]\n" + prompt("file") });
  assert.deepEqual(await run(fs, ["sample.zip"], "\nn\n"), { exitCode: 0, stdout: heading, stderr: prompt("file") + "error:  invalid response [{ENTER}]\n" + prompt("file") });
});

test("unzip rename prompt keeps -d display and destination", async () => {
  const fs = await fixture([{ name: "file", body: "a" }]); await run(fs, ["sample.zip", "-d", "dest"]);
  assert.deepEqual(await run(fs, ["sample.zip", "-d", "dest"], "r\nnew\n"), { exitCode: 0, stdout: heading + " extracting: dest/new                \n", stderr: prompt("dest/file") + "new name: " });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dest/new")).toString(), "a");
});

test("unzip archive comment, deflate and deferred symlink stdout match native", async () => {
  const fs = await fixture([{ name: "file", body: "hello" }, { name: "link", body: "file", mode: 0o120777 }]);
  assert.deepEqual(await run(fs, ["sample.zip"]), { exitCode: 0, stderr: "", stdout: heading + " extracting: file                    \n    linking: link                    -> file \nfinishing deferred symbolic links:\n  link                   -> file\n" });
  assert.equal(await readlinkFusePath(fs, "/work/link"), "file");
  await writeFuseFile(fs, "/work/sample.zip", zip([{ name: "compressed", body: "hello".repeat(100), method: 8 }], "hello\r\nworld"));
  assert.deepEqual(await run(fs, ["sample.zip"]), { exitCode: 0, stderr: "", stdout: heading + "hello\nworld\n  inflating: compressed              \n" });
});

test("unzip symlink -o replaces a regular file without following targets", async () => {
  const fs = await fixture([{ name: "link", body: "file", mode: 0o120777 }]);
  await writeFuseFile(fs, "/work/link", Buffer.from("old"));
  assert.equal((await run(fs, ["-o", "sample.zip"])).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/link"), "file");
});

for (const target of ["/outside", "../outside", "child/../../outside"]) test(`unzip confines symlink target ${target}`, async () => {
  const fs = await fixture([{ name: "link", body: target, mode: 0o120777 }]);
  assert.equal((await run(fs, ["sample.zip"])).exitCode, 2);
  await assert.rejects(statFusePath(fs, "/work/link", { followFinal: false }));
});

test("unzip rejects effective Unicode traversal and preserves the raw fixture", async () => {
  const name = "safe";
  const unicode = Buffer.from("../escape"); const extra = Buffer.alloc(9 + unicode.length);
  extra.writeUInt16LE(0x7075); extra.writeUInt16LE(5 + unicode.length, 2); extra[4] = 1;
  extra.writeUInt32LE(crc32(Buffer.from(name)), 5); extra.set(unicode, 9);
  const fs = await fixture([{ name, extra, body: "bad" }]);
  const before = await readFuseFile(fs, "/work/sample.zip");
  assert.equal((await run(fs, ["sample.zip"])).exitCode, 2);
  await assert.rejects(statFusePath(fs, "/escape")); await assert.rejects(statFusePath(fs, "/work/safe"));
  assert.deepEqual(await readFuseFile(fs, "/work/sample.zip"), before);
});

for (const reason of [undefined, null, false, 0, ""]) test(`unzip cleans staging after falsey publication failure ${String(reason)}`, async () => {
  const fs = await fixture([{ name: "file", body: "hello" }]); await writeFuseFile(fs, "/work/file", Buffer.from("keep"));
  const faulty = wrapped(fs, { async publish() { throw reason; } });
  assert.equal((await run(faulty, ["-o", "sample.zip"])).exitCode, 2);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "keep");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["file", "sample.zip"]);
});

for (const existing of [false, true]) test(`unzip waits for publication cleanup after abort with ${existing ? "existing" : "absent"} destination`, async () => {
  const fs = await fixture([{ name: "file", body: "x".repeat(4096) }]);
  if (existing) await writeFuseFile(fs, "/work/file", Buffer.from("keep"));
  const archive = await readFuseFile(fs, "/work/sample.zip");
  const controller = new AbortController();
  let publications = 0, consumedBytes = 0, closed = false;
  const faulty = wrapped(fs, { async publish(parent, name, source, options) {
    publications++;
    const observed = (async function* () {
      try {
        for await (const bytes of source) {
          yield bytes;
          consumedBytes += bytes.length;
          controller.abort(false);
        }
      } finally { closed = true; }
    })();
    return fs.publish!(parent, name, observed, options);
  } });
  await assert.rejects(run(faulty, ["-o", "sample.zip"], "", {}, { signal: controller.signal }), reason => reason === false);
  assert.equal(publications, 1, "cancellation must reach extraction publication");
  assert.ok(consumedBytes > 0 && consumedBytes <= 4096, "cancellation must follow consumption of member bytes");
  assert.equal(closed, true, "publication source must close before extraction rejects");
  assert.deepEqual(await readFuseFile(fs, "/work/sample.zip"), archive);
  if (existing) assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "keep");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), existing ? ["file", "sample.zip"] : ["sample.zip"]);
});

test("unzip refuses extraction over the archive through hardlink alias", async () => {
  const fs = await fixture([{ name: "alias", body: "bad" }]);
  await linkFusePath(fs, "/work/sample.zip", "/work/alias");
  assert.equal((await run(fs, ["-o", "sample.zip"])).exitCode, 2);
  assert.deepEqual(await readFuseFile(fs, "/work/alias"), await readFuseFile(fs, "/work/sample.zip"));
});

test("unzip directory payload CRC is validated even for empty payload", async () => {
  const fs = await fixture([{ name: "dir/", crc: 123 }]);
  assert.equal((await run(fs, ["sample.zip"])).exitCode, 2);
  await assert.rejects(statFusePath(fs, "/work/dir"));
});

test("unzip comments ending in LF do not gain a second newline", async () => {
  const fs = await fixture([{ name: "file", body: "a" }]);
  await writeFuseFile(fs, "/work/sample.zip", zip([{ name: "file", body: "a" }], "hello\n"));
  assert.equal((await run(fs, ["sample.zip"])).stdout, heading + "hello\n extracting: file                    \n");
});

test("unzip can extract an explicit root directory entry safely", async () => {
  const fs = await fixture([{ name: "empty/" }]);
  const result = await run(fs, ["sample.zip", "-d", "/"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/empty")).type, "directory");
});

test("unzip resolves an existing symlink target chain without escaping", async () => {
  const fs = await fixture([{ name: "link", body: "chain/outside", mode: 0o120777 }]);
  await mkdirFusePath(fs, "/outside"); await symlinkFusePath(fs, "/outside", "/work/chain");
  assert.equal((await run(fs, ["sample.zip"])).exitCode, 2);
  await assert.rejects(statFusePath(fs, "/work/link", { followFinal: false }));
});

test("unzip checks full member parent chain and default cwd symlinks", async () => {
  const fs = await fixture([{ name: "dir/file", body: "bad" }]);
  await mkdirFusePath(fs, "/outside"); await symlinkFusePath(fs, "/outside", "/work/dir");
  assert.equal((await run(fs, ["sample.zip"])).exitCode, 2);
  await assert.rejects(statFusePath(fs, "/outside/file"));
  await symlinkFusePath(fs, "/work", "/alias");
  assert.equal((await run(fs, ["sample.zip"], "", {}, { cwd: "/alias" })).exitCode, 2);
});

test("unzip rejects archive size and path, extra, destination depth bounds", async () => {
  for (const limits of [{ maxArchiveBytes: 50 }, { maxPathBytes: 8 }, { maxDepth: 1 }, { maxPaxBytes: 1 }]) {
    const extra = Buffer.from([0xfe, 0xca, 0, 0]);
    const fs = await fixture([{ name: "dir/file", body: "a", extra }]);
    assert.equal((await run(fs, ["sample.zip"], "", { limits })).exitCode, 2);
  }
});

test("unzip uses retained ranges without the old fallback file-size ceiling", async () => {
  const fs = await fixture();
  const fallback = fs;
  assert.equal((await run(fallback, ["sample.zip"], "", { limits: { maxBufferedFileBytes: 1 } })).exitCode, 0);
});

test("unzip overwrite stdin reads are bounded even for empty producer chunks", async () => {
  const fs = await fixture([{ name: "file", body: "a" }]); await run(fs, ["sample.zip"]);
  let pulls = 0;
  const stdin = { async *[Symbol.asyncIterator]() { while (pulls++ < 1000) yield new Uint8Array(); } };
  const result = await run(fs, ["sample.zip"], "", { limits: { maxPatternSteps: 50 } }, { stdin });
  assert.equal(result.exitCode, 2);
  assert.ok(pulls <= 51, String(pulls));
});

test("unzip registered cleanup waits for admitted publication and removes staging", async () => {
  const fs = await fixture([{ name: "file", body: "hello" }]);
  let unblock!: () => void;
  let entered!: () => void;
  const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  const cleanups: (() => void | Promise<void>)[] = [];
  const delayed = wrapped(fs, { async publish(...args) {
    entered(); await blocked;
    return fs.publish!(...args);
  } });
  const result = run(delayed, ["sample.zip"], "", {}, { registerCleanup(handler) { cleanups.push(handler); } });
  await enteredPromise;
  let settled = false;
  const closing = Promise.all(cleanups.map(cleanup => cleanup())).then(() => { settled = true; });
  await Promise.resolve(); assert.equal(settled, false);
  unblock(); await closing; await result;
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["sample.zip"]);
});

test("unzip never removes a replacement destination after failed publication", async () => {
  const fs = await fixture([{ name: "file", body: "hello" }]);
  const faulty = wrapped(fs, { async publish() {
    await writeFuseFile(fs, "/work/file", Buffer.from("not ours")); throw false;
  } });
  assert.equal((await run(faulty, ["sample.zip"])).exitCode, 2);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "not ours");
});

test("unzip cleanup waits for admitted retained archive reads", async () => {
  const fs = await fixture();
  let release!: () => void; let entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const controller = new AbortController();
  let settled = false, closed = false;
  const delayed = wrapped(fs, {
    async read(...args) { entered(); await blocked; return fs.read(...args); },
    async release(...args) { closed = true; return fs.release(...args); },
  });
  const pending = run(delayed, ["sample.zip"], "", {}, { signal: controller.signal }).then(
    () => { settled = true; return "unexpected success"; }, reason => { settled = true; return reason; },
  );
  await started; controller.abort(false);
  await new Promise<void>(resolve => setImmediate(resolve));
  const early = settled;
  release(); assert.equal(await pending, false);
  assert.equal(early, false, "invocation settled before admitted read completed");
  assert.equal(closed, true);
});

test("unzip bounds retained archive range operations", async () => {
  const fs = await fixture();
  let pulls = 0;
  const faulty = wrapped(fs, { async read(...args) { pulls++; return fs.read(args[0], args[1], args[2], Math.min(args[3], 1), args[4]); } });
  assert.equal((await run(faulty, ["sample.zip"], "", { limits: { maxPatternSteps: 50 } })).exitCode, 2);
  assert.ok(pulls <= 51, String(pulls));
});

for (const replacement of ["symlink", "file"]) test(`unzip rejects destination ${replacement} replacement before publication`, async () => {
  const fs = await fixture([{ name: "file", body: "hello", mode: 0o100640 }]);
  await writeFuseFile(fs, "/outside", Buffer.from("keep"), { mode: 0o604 });
  await setattrFusePath(fs, "/outside", { atimeNs: 946684800000000000n, mtimeNs: 946684800000000000n });
  const before = await statFusePath(fs, "/outside");
  const faulty = wrapped(fs, { async publish(...args) {
    if (replacement === "symlink") await symlinkFusePath(fs, "/outside", "/work/file");
    else await writeFuseFile(fs, "/work/file", Buffer.from("not ours"));
    return fs.publish!(...args);
  } });
  assert.equal((await run(faulty, ["sample.zip"])).exitCode, 2);
  const outside = await statFusePath(fs, "/outside");
  assert.equal(outside.mode, before.mode);
  assert.equal(outside.mtimeNs, before.mtimeNs);
  assert.equal(Buffer.from(await readFuseFile(fs, "/outside")).toString(), "keep");
});

test("unzip checks publication parents before mutation and cleanup", async () => {
  const fs = await fixture([{ name: "dir/file", body: "hello" }]);
  await mkdirFusePath(fs, "/outside");
  await writeFuseFile(fs, "/outside/file", Buffer.from("keep"), { mode: 0o604 });
  const before = await statFusePath(fs, "/outside/file");
  const faulty = wrapped(fs, { async publish(...args) {
    await renameFusePath(fs, "/work/dir", "/work/held-dir");
    await symlinkFusePath(fs, "/outside", "/work/dir");
    return fs.publish!(...args);
  } });
  assert.equal((await run(faulty, ["sample.zip"])).exitCode, 2);
  const outside = await statFusePath(fs, "/outside/file");
  assert.equal(outside.mode, before.mode);
  assert.equal(outside.mtimeNs, before.mtimeNs);
  assert.equal(Buffer.from(await readFuseFile(fs, "/outside/file")).toString(), "keep");
});

test("unzip checks directory identity atomically before metadata restoration", async () => {
  const fs = await fixture([{ name: "dir/", mode: 0o40750 }]);
  await mkdirFusePath(fs, "/outside"); await setattrFusePath(fs, "/outside", { atimeNs: 946684800000000000n, mtimeNs: 946684800000000000n });
  const before = await statFusePath(fs, "/outside");
  const faulty = wrapped(fs, { async setattr(...args) {
    await renameFusePath(fs, "/work/dir", "/work/held-dir"); await symlinkFusePath(fs, "/outside", "/work/dir");
    return fs.setattr!(...args);
  } });
  assert.equal((await run(faulty, ["sample.zip"])).exitCode, 2);
  assert.equal((await statFusePath(fs, "/outside")).mtimeNs, before.mtimeNs);
});

test("unzip preserves both publication and falsey retained-cleanup failures", async () => {
  const fs = await fixture([{ name: "file", body: "hello" }]);
  const original = new Error("publication failed");
  const observed: unknown[] = [];
  const faulty = wrapped(fs, {
    async publish() { throw new AggregateError([original, false], "publication and owned cleanup failed"); },
  });
  const result = await run(faulty, ["sample.zip"], "", {}, { onInternalError(error) { observed.push(error); } });
  assert.equal(result.exitCode, 2);
  assert.equal(observed.length, 1);
  assert.ok(observed[0] instanceof AggregateError);
  assert.deepEqual(observed[0].errors, [original, false]);
});

test("unzip preserves publication failures without attempting path cleanup", async () => {
  const fs = await fixture([{ name: "file", body: "hello" }]);
  const original = new Error("publication failed");
  const observed: unknown[] = [];
  const faulty = wrapped(fs, { async publish() { throw original; }, async unlink() { assert.fail("must not remove paths after owned publication fails"); } });
  assert.equal((await run(faulty, ["sample.zip"], "", {}, { onInternalError(error) { observed.push(error); } })).exitCode, 2);
  assert.deepEqual(observed, [original]);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["sample.zip"]);
});

for (const replacement of ["symlink", "directory"] as const) test(`unzip rejects ancestor ${replacement} swap at atomic publication`, async () => {
  const fs = await fixture([{ name: "sub/input", body: "attacker payload" }]);
  await mkdirFusePath(fs, "/work/out/sub", { recursive: true });
  await mkdirFusePath(fs, "/work/private");
  const faulty = wrapped(fs, { async publish(...args) {
    await renameFusePath(fs, "/work/out", "/work/private/out");
    if (replacement === "symlink") await symlinkFusePath(fs, "private/out", "/work/out");
    else {
      await mkdirFusePath(fs, "/work/out");
      await renameFusePath(fs, "/work/private/out/sub", "/work/out/sub");
    }
    return fs.publish!(...args);
  } });
  const result = await run(faulty, ["-o", "sample.zip", "-d", "out"]);
  assert.notEqual(result.exitCode, 0);
  await assert.rejects(statFusePath(fs, "/work/private/out/sub/input", { followFinal: false }));
  await assert.rejects(statFusePath(fs, "/work/out/sub/input", { followFinal: false }));
});

test("unzip rejects a backend without atomic publication before consuming payload", async () => {
  const fs = await fixture([{ name: "input", body: "payload" }]);
  const unsupported = wrapped(fs, { publish: undefined });
  const result = await run(unsupported, ["sample.zip"]);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /atomic file publication/u);
  await assert.rejects(statFusePath(fs, "/work/input", { followFinal: false }));
});

test("unzip lists and streams via bounded retained ranges without whole-file reads", async () => {
  const fs = await fixture([{ name: "large", body: new Uint8Array(512 * 1024).fill(65) }]);
  let read = 0;
  const ranged = wrapped(fs, {
    async read(...args) {
      assert.ok(args[3] <= 65536);
      read += args[3];
      return fs.read(...args);
    },
  });
  const listed = await run(ranged, ["-Z1", "sample.zip"]);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stdout, "large\n");
  assert.ok(read < 200000);
  const streamed = await run(ranged, ["-p", "sample.zip"]);
  assert.equal(streamed.exitCode, 0, streamed.stderr);
  assert.equal(streamed.stdout.length, 512 * 1024);
});

test("unzip stages stdin through the injected filesystem before range reads", async () => {
  const fs = await fixture();
  const bytes = zip([{ name: "large", body: new Uint8Array(100003).fill(65) }]);
  let stages = 0;
  const view = wrapped(fs, { async createAnonymous(...args) { stages++; return fs.createAnonymous!(...args); } });
  const result = await run(view, ["-p", "-"], "", { limits: { maxInputMemoryBytes: 1024, maxBufferedFileBytes: 1024 } }, {
    stdin: (async function* () { for (let offset = 0; offset < bytes.length; offset += 997) yield bytes.subarray(offset, offset + 997); })(),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "A".repeat(100003));
  assert.ok(stages >= 1, "stdin and indexed metadata use anonymous storage");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["sample.zip"]);
});

for (const mode of ["-p", "-c", "-Z1", "-t", "-tqq", "-l", "-v", "-oq"]) {
  test(`unzip ${mode} diagnoses unmatched exclusions without changing status or payload`, async () => {
    const baseline = await run((await fixture()), [mode, "sample.zip", "hello.txt"]);
    const result = await run((await fixture()), [mode, "sample.zip", "hello.txt", "-x", "no-such", "folder/data.txt"]);
    const warning = "caution: excluded filename not matched:  no-such\ncaution: excluded filename not matched:  folder/data.txt\n";
    assert.equal(result.exitCode, baseline.exitCode);
    if (mode.startsWith("-t")) {
      assert.equal(result.stderr, baseline.stderr);
      assert.ok(result.stdout.includes(warning));
      assert.equal(result.stdout.replace(warning, ""), baseline.stdout);
    } else {
      assert.equal(result.stdout, baseline.stdout);
      assert.equal(result.stderr, mode === "-l" || mode === "-v" ? "" : warning);
    }
  });
}

test("unzip exclusion matching stops at the first match and honors case folding", async () => {
  const result = await run((await fixture()), ["-Cp", "sample.zip", "-x", "*.TXT", "hello.txt"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "caution: excluded filename not matched:  hello.txt\n" });
  const matched = await run((await fixture()), ["-Cp", "sample.zip", "-x", "HELLO.TXT"]);
  assert.deepEqual(matched, { exitCode: 0, stdout: "data\n", stderr: "" });
});

for (const flags of [0, 1, 2, 3, 7]) {
  test(`unzip restores file and directory timestamps with UT flags ${flags}`, async () => {
    const extra = Buffer.alloc(5 + ((flags & 1) + ((flags >> 1) & 1) + ((flags >> 2) & 1)) * 4);
    extra.writeUInt16LE(0x5455, 0); extra.writeUInt16LE(extra.length - 4, 2); extra[4] = flags;
    let offset = 5;
    for (const [flag, seconds] of [[1, 1700000001], [2, 1900000123], [4, 1600000000]] as const) {
      if (flags & flag) { extra.writeInt32LE(seconds, offset); offset += 4; }
    }
    const centralExtra = Buffer.from(extra.subarray(0, flags & 1 ? 9 : 5));
    centralExtra.writeUInt16LE(centralExtra.length - 4, 2);
    const fields = flags ? { extra, centralExtra } : {};
    const fs = await fixture([{ name: "folder/", ...fields }, { name: "folder/guide.md", body: "guide", ...fields }]);
    const result = await run(fs, ["-oq", "sample.zip"]);
    assert.equal(result.exitCode, 0, result.stderr);
    for (const path of ["/work/folder", "/work/folder/guide.md"]) {
      const stat = await statFusePath(fs, path, { followFinal: false });
      const modified = flags & 1 ? 1700000001000 : new Date(2024, 0, 2, 3, 4, 6).getTime();
      assert.equal(stat.mtimeNs, BigInt(modified) * 1_000_000n);
      assert.equal(stat.atimeNs, BigInt(flags & 2 ? 1900000123000 : modified) * 1_000_000n);
    }
  });
}

for (const mode of ["-t", "-tq", "-tqq"]) test(`unzip ${mode} reports zero tested files after exclusions`, async () => {
  const result = await run((await fixture()), [mode, "sample.zip", "-x", "*"]);
  assert.deepEqual(result, { exitCode: 11, stderr: "", stdout:
    (mode === "-t" ? heading : "") + (mode === "-tqq" ? "" : "Caution:  zero files tested in sample.zip.\n") });
});

test("unzip keeps the checksum failure when per-member forget also rejects", async () => {
  const memory = await fixture([{ name: 'nested/file', body: 'payload', crc: 1 }]), core = memory;
  let publishing = false, rejected = false;
  const fs = { ...core,
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) { publishing = true; return core.publish!(...args); },
    async forget(...args: Parameters<typeof core.forget>) {
      await core.forget(...args);
      if (publishing && !rejected) { rejected = true; throw new Error('secondary forget failure'); }
    },
  };
  const result = await run(fs, ['-qq', 'sample.zip']);
  assert.equal(rejected, true);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /CRC|checksum/i);
  assert.doesNotMatch(result.stderr, /internal error|secondary/);
});

// Compact APPNOTE streams recorded against Info-ZIP UnZip 6.00.
for (const [method, flags, compressed, body, label] of [
  [1, 0, "41020a04", "AAAAAA", "Shrunk"],
  [6, 6, "0ff7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f703f5f5f5f503f5f5f5f5fbf60afc0000", "ABABABABABABABABABABABABABABABABABABABABABABABABABABABABABABABABABAB", "Implode"],
  [9, 0, "010400fbff41424142", "ABAB", "Def64N"],
] as const) test(`unzip selects, lists, tests and extracts method ${method} mixed with stored and deflated entries`, async () => {
  const members: Member[] = [
    { name: "legacy", body, method, flags, compressed: Buffer.from(compressed, "hex") },
    { name: "stored", body: "stored\n" }, { name: "deflated", body: "deflated\n", method: 8 },
  ];
  const fs = await fixture(members);
  assert.deepEqual(await run(fs, ["-p", "sample.zip", "stored", "deflated"]), { exitCode: 0, stdout: "stored\ndeflated\n", stderr: "" });
  assert.deepEqual(await run(fs, ["-p", "sample.zip", "legacy"]), { exitCode: 0, stdout: body, stderr: "" });
  assert.deepEqual(await run(fs, ["-Z1", "sample.zip"]), { exitCode: 0, stdout: "legacy\nstored\ndeflated\n", stderr: "" });
  const listing = await run(fs, ["-v", "sample.zip"]);
  assert.equal(listing.exitCode, 0, listing.stderr);
  assert.ok(listing.stdout.includes(label), listing.stdout);
  assert.deepEqual(await run(fs, ["-tqq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await run(fs, ["-qq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/legacy")).toString(), body);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/stored")).toString(), "stored\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/deflated")).toString(), "deflated\n");
  const corrupt = await fixture([{ ...members[0]!, crc: 1 }, members[1]!]);
  assert.deepEqual(await run(corrupt, ["-p", "sample.zip", "stored"]), { exitCode: 0, stdout: "stored\n", stderr: "" });
  assert.equal((await run(corrupt, ["-qq", "sample.zip", "legacy"])).exitCode, 2);
  assert.deepEqual((await readFuseDirectory(corrupt, "/work")).map(entry => Buffer.from(entry.name).toString()), ["sample.zip"]);
});

// Recorded with Info-ZIP UnZip 6.00 (Unix); fixtures remain entirely in memory.
for (const [option, first, second] of [
  ["-a", "a\nb\ncd", "a\r\nb\rc\x1ad\x1a"],
  ["-aa", "a\nb\ncd", "a\nb\ncd"],
  ["-ab", "a\r\nb\rc\x1ad\x1a", "a\r\nb\rc\x1ad\x1a"],
  ["-ba", "a\nb\ncd", "a\r\nb\rc\x1ad\x1a"],
] as const) test(`unzip ${option} converts text according to attributes and option order`, async () => {
  const fs = await fixture([{ name: "DOS.TXT", host: 0, internalAttributes: 1, body: "a\r\nb\rc\x1ad\x1a" }, { name: "Unix.TXT", body: "a\r\nb\rc\x1ad\x1a" }]);
  assert.deepEqual(await run(fs, [option, "-qq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/DOS.TXT")).toString(), first);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/Unix.TXT")).toString(), second);
  assert.deepEqual(await run(fs, [option, "-p", "sample.zip"]), { exitCode: 0, stdout: first + second, stderr: "" });
});
for (const [option, unix] of [["-L", "Unix.TXT"], ["-LL", "unix.txt"]]) test(`unzip ${option} respects creator case conventions`, async () => {
  const fs = await fixture([{ name: "DOS.TXT", host: 0, body: "dos" }, { name: "Unix.TXT", body: "unix" }]);
  assert.deepEqual(await run(fs, [option!, "-qq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dos.txt")).toString(), "dos");
  assert.equal(Buffer.from(await readFuseFile(fs, `/work/${unix}`)).toString(), "unix");
});
for (const option of ["-D", "-DD"]) test(`unzip ${option} suppresses the selected timestamps`, async () => {
  const fs = await fixture([{ name: "dir/", mode: 0o40700 }, { name: "dir/file", body: "data" }]);
  assert.deepEqual(await run(fs, [option, "-qq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
  const modified = BigInt(new Date(2024, 0, 2, 3, 4, 6).getTime()) * 1000000n;
  assert.notEqual((await statFusePath(fs, "/work/dir")).mtimeNs, modified);
  assert.equal((await statFusePath(fs, "/work/dir")).mode! & 0o777, 0o700);
  const actual = (await statFusePath(fs, "/work/dir/file")).mtimeNs;
  if (option === "-D") assert.equal(actual, modified); else assert.notEqual(actual, modified);
});
for (const [flags, overwrite] of [["-Bqq", false], ["-nBqq", false], ["-Bnqq", false], ["-noBqq", false], ["-onBqq", false], ["-Boqq", true], ["-oBqq", true]] as const) test(`unzip ${flags} backs up existing files without reading stdin`, async () => {
  const fs = await fixture([{ name: "file", body: "new" }]);
  await writeFuseFile(fs, "/work/file", Buffer.from("old"));
  await writeFuseFile(fs, "/work/file~", Buffer.from("older"));
  await writeFuseFile(fs, "/work/file~1", Buffer.from("oldest"));
  let reads = 0;
  const stdin = { async *[Symbol.asyncIterator]() { reads++; yield Buffer.from("n\n"); } };
  const result = await run(fs, [flags, "sample.zip"], "", {}, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, flags.includes("n") && flags.includes("o") ? "caution:  both -n and -o specified; ignoring -o\n" : "");
  assert.equal(reads, 0, "backup extraction consumed overwrite input");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "new");
  assert.equal(Buffer.from(await readFuseFile(fs, overwrite ? "/work/file~" : "/work/file~2")).toString(), "old");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file~1")).toString(), "oldest");
  if (!overwrite) assert.equal(Buffer.from(await readFuseFile(fs, "/work/file~")).toString(), "older");
});
test("unzip -T updates only the archive timestamp without extracting entries", async () => {
  const fs = await fixture();
  assert.deepEqual(await run(fs, ["-T", "sample.zip"]), { exitCode: 0, stdout: "Updated time stamp for sample.zip.\n", stderr: "" });
  assert.equal((await statFusePath(fs, "/work/sample.zip")).mtimeNs, BigInt(new Date(2024, 0, 2, 3, 4, 6).getTime()) * 1000000n);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["sample.zip"]);
});
test("unzip -U escapes Unicode names and -UU ignores Unicode path extra fields", async () => {
  const raw = Buffer.from("fallback.txt"), name = Buffer.from("é😀.txt");
  const extra = Buffer.alloc(9 + name.length);
  extra.writeUInt16LE(0x7075); extra.writeUInt16LE(5 + name.length, 2); extra[4] = 1;
  extra.writeUInt32LE(crc32(raw), 5); name.copy(extra, 9);
  for (const [option, path] of [["-U", "#U00e9#L01f600.txt"], ["-UU", "fallback.txt"], ["", "é😀.txt"]]) {
    const fs = await fixture([{ name: "fallback.txt", body: "data", extra }]);
    assert.deepEqual(await run(fs, [...(option ? [option] : []), "-qq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(Buffer.from(await readFuseFile(fs, `/work/${path}`)).toString(), "data");
  }
});
test("unzip -X restores optional Unix ownership without restoring privileged mode bits", async () => {
  const extra = Buffer.from([0x75, 0x78, 11, 0, 1, 4, 0x40, 0xe2, 1, 0, 4, 0x47, 0x94, 3, 0]);
  const fs = await fixture([{ name: "dir/", extra, mode: 0o44755 }, { name: "dir/file", body: "data", extra, mode: 0o106755 }]);
  const owners: Array<{ type: string; uid: number | undefined; gid: number | undefined }> = [];
  const capable: FuseFileSystem = { ...fs,
    async setattr(ino, attributes, handle, options) {
      const { uid, gid, ...ordinary } = attributes;
      if (uid !== undefined || gid !== undefined) owners.push({ type: (await fs.getattr(ino)).type, uid, gid });
      return fs.setattr!(ino, ordinary, handle, options);
    },
  };
  assert.deepEqual(await run(capable, ["-Xqq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
  for (const path of ["/work/dir", "/work/dir/file"]) {
    const stat = await statFusePath(capable, path);
    assert.equal(stat.mode! & 0o7000, 0);
  }
  assert.deepEqual(owners, [{ type: "file", uid: 123456, gid: 234567 }, { type: "directory", uid: 123456, gid: 234567 }]);
});

for (const method of [0, 8]) for (const readSize of [1, 7, 65536]) {
  for (const option of ["-a", "-aa", "-b"]) for (const output of ["-p", "-qq"]) {
    test(`unzip text CR adjacency: method ${method}, read ${readSize}, ${option} ${output}`, async () => {
      const prefix = "x".repeat(510);
      const body = prefix + "a\r\x1a\nb\r\x1a\x1a\nc\r\nd\re\nf\x1ag\x1a";
      // Info-ZIP removes Ctrl-Z, but only coalesces CR and LF adjacent in the input.
      const expected = option === "-b" ? body : prefix + "a\n\nb\n\nc\nd\ne\nfg";
      const memory = await fixture([{ name: "file", body, method, internalAttributes: option === "-aa" ? 0 : 1 }]);
      const fs = wrapped(memory, {
        read(ino, fh, offset, length, options) { return memory.read(ino, fh, offset, Math.min(length, readSize), options); },
      });
      const result = await run(fs, [option, output, "sample.zip", "file"], "", { limits: { chunkSize: 512 } });
      assert.deepEqual(result, { exitCode: 0, stdout: output === "-p" ? expected : "", stderr: "" });
      if (output === "-qq") assert.deepEqual(Buffer.from(await readFuseFile(memory, "/work/file")), Buffer.from(expected));
    });
  }
}

test("unzip converts text across chunk boundaries and preserves raw CRC and byte limits", async () => {
  const body = "x".repeat(511) + "\r\ny\rz\x1a";
  const fs = await fixture([{ name: "file", body, internalAttributes: 1 }]);
  assert.deepEqual(await run(fs, ["-ap", "sample.zip"], "", { limits: { chunkSize: 512 } }), { exitCode: 0, stdout: "x".repeat(511) + "\ny\nz", stderr: "" });
  const limited = await run(fs, ["-aqq", "sample.zip"], "", { limits: { maxEntryBytes: 515 } });
  assert.equal(limited.exitCode, 2);
  await assert.rejects(statFusePath(fs, "/work/file"));
});

test("unzip -a reports recorded text and binary annotations", async () => {
  const fs = await fixture([{ name: "DOS.TXT", internalAttributes: 1, body: "a\r\n" }, { name: "Unix.TXT", body: "b\r\n" }]);
  assert.deepEqual(await run(fs, ["-a", "sample.zip"]), {
    exitCode: 0, stderr: "", stdout: heading + " extracting: DOS.TXT                 [text]  \n extracting: Unix.TXT                [binary]\n",
  });
});

test("unzip -L matches converted names and preserves mixed-case creator names", async () => {
  const fs = await fixture([{ name: "DOS.TXT", host: 0, body: "dos" }, { name: "Unix.TXT", body: "unix" }]);
  assert.deepEqual(await run(fs, ["-Lp", "sample.zip", "dos.txt"]), { exitCode: 0, stdout: "dos", stderr: "" });
  assert.equal((await run(fs, ["-Lp", "sample.zip", "DOS.TXT"])).exitCode, 11);
  assert.deepEqual(await run(fs, ["-Lp", "sample.zip", "Unix.TXT"]), { exitCode: 0, stdout: "unix", stderr: "" });
});

test("unzip -B leaves both files intact if payload verification fails", async () => {
  const fs = await fixture([{ name: "file", body: "new", crc: 1 }]);
  await writeFuseFile(fs, "/work/file", Buffer.from("old"));
  await writeFuseFile(fs, "/work/file~", Buffer.from("older"));
  assert.equal((await run(fs, ["-Boqq", "sample.zip"])).exitCode, 2);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "old");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file~")).toString(), "older");
});

test("unzip -B refuses backup aliases to its archive and symlinks outside the root", async () => {
  for (const alias of ["archive", "symlink"]) {
    const fs = await fixture([{ name: "file", body: "new" }]);
    await writeFuseFile(fs, "/work/file", Buffer.from("old"));
    if (alias === "archive") await linkFusePath(fs, "/work/sample.zip", "/work/file~");
    else await symlinkFusePath(fs, "/outside", "/work/file~");
    const before = await readFuseFile(fs, "/work/sample.zip");
    assert.equal((await run(fs, ["-Boqq", "sample.zip"])).exitCode, 2);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "old");
    assert.deepEqual(await readFuseFile(fs, "/work/sample.zip"), before);
  }
});

test("unzip -B checks a backup destination changed during publication", async () => {
  const memory = await fixture([{ name: "file", body: "new" }]);
  await writeFuseFile(memory, "/work/file", Buffer.from("old"));
  const fs: FuseFileSystem = { ...memory, async publish(parent, name, source, options) {
    if (options.backup) await writeFuseFile(memory, "/work/file~", Buffer.from("concurrent"));
    return memory.publish!(parent, name, source, options);
  } };
  assert.equal((await run(fs, ["-Boqq", "sample.zip"])).exitCode, 2);
  assert.equal(Buffer.from(await readFuseFile(memory, "/work/file")).toString(), "old");
  assert.equal(Buffer.from(await readFuseFile(memory, "/work/file~")).toString(), "concurrent");
});

test("unzip -X respects a filesystem that does not support ownership", async () => {
  const extra = Buffer.from([0x75, 0x78, 5, 0, 1, 1, 12, 1, 34]);
  const fs = await fixture([{ name: "file", body: "data", extra }]);
  assert.equal((await run(fs, ["-Xqq", "sample.zip"])).exitCode, 2);
  assert.deepEqual(await run(fs, ["-oqq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await statFusePath(fs, "/work/file")).uid, 0);
});

test("unzip -T uses the newest member without decoding payloads or selecting filenames", async () => {
  const timestamp = (seconds: number) => { const extra = Buffer.from([0x55, 0x54, 5, 0, 1, 0, 0, 0, 0]); extra.writeInt32LE(seconds, 5); return extra; };
  const fs = await fixture([{ name: "new", body: "bad CRC", crc: 1, extra: timestamp(1800000000) }, { name: "old", extra: timestamp(1700000000) }]);
  assert.deepEqual(await run(fs, ["-Tq", "sample.zip", "old"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal((await statFusePath(fs, "/work/sample.zip")).mtimeNs, 1800000000000000000n);
});

test("unzip -U keeps expanded names inside path limits", async () => {
  const fs = await fixture([{ name: "éééé.txt", body: "data", flags: 0x800 }]);
  const result = await run(fs, ["-Uqq", "sample.zip"], "", { limits: { maxPathBytes: 20 } });
  assert.equal(result.exitCode, 2);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["sample.zip"]);
});

// Info-ZIP 6.0 manual: filename-only archive wildcards, environment defaults,
// and one minus operator per quiet level (ENVIRONMENT OPTIONS).
test("unzip expands archive filename wildcards and retains literal suffix lookup", async () => {
  const fs = await fixture([{ name: "one", body: "first" }]);
  await writeFuseFile(fs, "/work/second.zip", zip([{ name: "two", body: "second" }]));
  assert.deepEqual(await run(fs, ["-p", "s*.zip"]), { exitCode: 0, stdout: "firstsecond", stderr: "" });
  assert.deepEqual(await run(fs, ["-p", "s?mple.[z]ip"]), { exitCode: 0, stdout: "first", stderr: "" });
  assert.deepEqual(await run(fs, ["-p", "sample"]), { exitCode: 0, stdout: "first", stderr: "" });
  assert.equal((await run(fs, ["-p", "missing*.zip"])).exitCode, 9);
  assert.equal((await run(fs, ["-p", "*/sample.zip"])).exitCode, 9);
  assert.equal((await readFuseDirectory(fs, "/work")).length, 2);
  assert.equal((await run(fs, ["-qq", "s*.zip"])).exitCode, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/two")).toString(), "second");
});

test("unzip applies environment defaults and minus operators before extracting", async () => {
  const fs = await fixture([{ name: "one", body: "first" }]);
  for (const env of [{ UNZIP: "-qq" }, { UNZIPOPT: "-qq" }]) {
    assert.deepEqual(await run(fs, ["-t", "sample.zip"], "", {}, { env }), { exitCode: 0, stdout: "", stderr: "" });
    const result = await run(fs, ["---qt", "sample.zip"], "", {}, { env });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.startsWith(heading));
    assert.ok(result.stdout.includes("testing:"));
  }
  const precedence = await run(fs, ["-t", "sample.zip"], "", {}, { env: { UNZIP: "-q", UNZIPOPT: "-qq" } });
  assert.ok(precedence.stdout.includes("No errors detected"));
  await writeFuseFile(fs, "/work/one", Buffer.from("old"));
  const result = await run(fs, ["--n", "-oq", "sample.zip"], "", {}, { env: { UNZIP: "-n" } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/one")).toString(), "first");
});

test("unzip bounds wildcard traversal and shares member budgets across archives", async () => {
  const fs = await fixture([{ name: "one", body: "first" }]);
  await writeFuseFile(fs, "/work/second.zip", zip([{ name: "two", body: "second" }]));
  const result = await run(fs, ["-p", "s*.zip"], "", { limits: { maxTotalBytes: 6 } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "first");
  assert.match(result.stderr, /limit exceeded/);
  const traversal = await run(fs, ["-p", "absent*.zip"], "", { limits: { maxMembers: 1 } });
  assert.equal(traversal.exitCode, 2);
  assert.match(traversal.stderr, /directory entry limit/);
  const defaults = await run(fs, ["sample.zip"], "", { limits: { maxArgumentBytes: 16 } }, { env: { UNZIP: "-qq -qq -qq" } });
  assert.equal(defaults.exitCode, 2);
  assert.match(defaults.stderr, /argument byte limit/);
});

test("unzip explicit negative modifiers override extended environment defaults", async () => {
  const fs = await fixture([{ name: "FILE.TXT", body: "a\r\n", internalAttributes: 1 }]);
  const result = await run(fs, ["---a", "---L", "---D", "--B", "--T", "---U", "--X", "-qq", "sample.zip"], "", {}, { env: { UNZIP: "-aaLLDDBTUUX" } });
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/FILE.TXT")).toString(), "a\r\n");
  assert.equal((await statFusePath(fs, "/work/FILE.TXT")).mtimeNs, BigInt(new Date(2024, 0, 2, 3, 4, 6).getTime()) * 1000000n);
});

// Info-ZIP UnZip 6.0 DIAGNOSTICS: 10 = invalid options, 51 = premature
// archive end, 81 = unsupported compression; a member CRC error is 2.
test("unzip distinguishes invalid options, unsupported compression and truncated archives", async () => {
  const fs = await fixture([{ name: "file", body: "ok" }]);
  for (const args of [["-Q", "sample.zip"], ["sample.zip", "-d"], ["-t", "-p", "sample.zip"]]) {
    const result = await run(fs, args);
    assert.equal(result.exitCode, 10, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("unzip: "));
  }
  await writeFuseFile(fs, "/work/sample.zip", zip([{ name: "file", body: "ok", method: 98 }]));
  const unsupported = await run(fs, ["-tqq", "sample.zip"]);
  assert.equal(unsupported.exitCode, 81, unsupported.stderr);
  assert.match(unsupported.stderr, /unsupported compression method/);
  const bytes = zip([{ name: "file", body: "ok" }]);
  await writeFuseFile(fs, "/work/sample.zip", zip([{ name: "file", body: "ok", flags: 1 }]));
  const truncated = await run(fs, ["-qq", "sample.zip"]);
  assert.equal(truncated.exitCode, 51, truncated.stderr);
  assert.match(truncated.stderr, /truncated encryption header/);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["sample.zip"]);
  await writeFuseFile(fs, "/work/sample.zip", bytes);
  assert.deepEqual(await run(fs, ["-tqq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
});

for (const mode of ["-t", "-oq", "-p"]) test(`unzip ${mode} continues after a member CRC failure`, async () => {
  const fs = await fixture([{ name: "broken", body: "bad", crc: 1 }, { name: "healthy", body: "good" }]);
  await writeFuseFile(fs, "/work/broken", Buffer.from("original"));
  const result = await run(fs, [mode, "sample.zip"]);
  assert.equal(result.exitCode, 2, result.stderr);
  assert.match(result.stderr, /broken.*CRC32 mismatch/);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/broken")).toString(), "original");
  if (mode === "-oq") assert.equal(Buffer.from(await readFuseFile(fs, "/work/healthy")).toString(), "good");
  else await assert.rejects(statFusePath(fs, "/work/healthy"));
  if (mode === "-t") {
    assert.match(result.stdout, /testing: healthy +OK/);
    assert.match(result.stdout, /At least one error/);
  }
  if (mode === "-p") assert.equal(result.stdout, "badgood");
});

for (const anonymousFiles of [false, true]) for (const layout of ["contiguous", "gap", "unused-middle", "unused-tail"]) test(`unzip accepts ${layout} records, anonymousFiles=${anonymousFiles}`, async () => {
  const members = [{ name: "first", body: "one" }, { name: "unused", body: "old" }, { name: "last", body: "two" }];
  let bytes = Buffer.from(zip(members));
  if (layout !== "contiguous") {
    const central = bytes.readUInt32LE(bytes.length - 6);
    const removed = layout === "unused-tail" ? 2 : 1;
    const start = central + members.slice(0, removed).reduce((size, member) => size + 46 + member.name.length, 0);
    const length = 46 + members[removed]!.name.length;
    if (layout === "gap") bytes.fill(0, 30 + 5 + 3, 30 + 5 + 3 + 30 + 6 + 3);
    bytes = Buffer.concat([bytes.subarray(0, start), bytes.subarray(start + length)]);
    bytes.writeUInt16LE(2, bytes.length - 14); bytes.writeUInt16LE(2, bytes.length - 12);
    bytes.writeUInt32LE(bytes.length - 22 - central, bytes.length - 10);
    members.splice(removed, 1);
  }
  const memory = await fixture();
  await writeFuseFile(memory, "/work/sample.zip", bytes);
  let scratch = 0;
  const fs: FuseFileSystem = { ...memory,
    async getattr(...args) { return { ...await memory.getattr(...args), anonymousFiles }; },
    async lookup(...args) { const entry = await memory.lookup(...args); return { ...entry, attr: { ...entry.attr, anonymousFiles } }; },
    async createAnonymous(...args) { scratch++; return memory.createAnonymous!(...args); },
  };
  assert.deepEqual(await run(fs, ["-Z1", "sample.zip"], "", { limits: { maxBufferedFileBytes: 1 } }), { exitCode: 0, stdout: members.map(member => member.name + "\n").join(""), stderr: "" });
  assert.deepEqual(await run(fs, ["-p", "sample.zip", "first"], "", { limits: { maxBufferedFileBytes: 1 } }), { exitCode: 0, stdout: "one", stderr: "" });
  assert.equal(scratch > 0, anonymousFiles);
  assert.deepEqual(await run(fs, ["-qq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
  for (const member of members) assert.equal(Buffer.from(await readFuseFile(fs, "/work/" + member.name)).toString(), member.body);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["sample.zip", ...members.map(member => member.name)].sort());
  assert.deepEqual(await readFuseFile(fs, "/work/sample.zip"), new Uint8Array(bytes));
  const bounded = await run(fs, ["-p", "sample.zip", "first"], "", { limits: { maxArchiveBytes: bytes.length - 1 } });
  assert.equal(bounded.exitCode, 2); assert.equal(bounded.stdout, "");
});

// Info-ZIP 6.00 streams payload and exits successfully for these optional fields.
for (const kind of ["duplicate", "stale-path", "stale-comment"]) test(`unzip falls back for ${kind} extra fields`, async () => {
  const extra = kind === "duplicate" ? Buffer.from([0xfe, 0xca, 0, 0, 0xfe, 0xca, 0, 0]) : Buffer.alloc(13);
  if (kind !== "duplicate") {
    extra.writeUInt16LE(kind === "stale-path" ? 0x7075 : 0x6375);
    extra.writeUInt16LE(9, 2); extra[4] = 1; extra.writeUInt32LE(1, 5); extra.write("evil", 9);
  }
  const fs = await fixture([{ name: "file", body: "payload", extra }]);
  const result = await run(fs, ["-p", "sample.zip", "file"]);
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "payload");
  assert.deepEqual(await run(fs, ["-qq", "sample.zip"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "payload");
  await assert.rejects(statFusePath(fs, "/work/evil"));
});

// APPNOTE method IDs: deprecated/current Zstandard and PPMd. Metadata needs no decoder.
for (const method of [20, 93, 98, 99]) test(`unzip inspects opaque method ${method} without extraction`, async () => {
  const fs = await fixture([{ name: "opaque", body: "payload", method, version: 63,
    ...(method === 99 ? { flags: 1, crc: 0, compressed: new Uint8Array(32), extra: aesExtra({ strength: 128, version: 2 }, 93) } : {}),
  }, { name: "stored", body: "ok" }]);
  for (const option of ["-l", "-v", "-Z1", "-Zv"]) {
    const result = await run(fs, [option, "sample.zip"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.includes("opaque"));
    assert.ok(result.stdout.includes("stored"));
    if (option === "-Z1") assert.equal(result.stdout, "opaque\nstored\n");
    if (option === "-v") assert.ok(result.stdout.includes(`m${method}`));
  }
  assert.equal((await run(fs, ["-z", "sample.zip"])).exitCode, 0);
  const unsupported = await run(fs, ["-qq", "sample.zip"]);
  assert.equal(unsupported.exitCode, 81, unsupported.stderr);
  assert.match(unsupported.stderr, /unsupported compression method/);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["sample.zip"]);
  const limited = await run(fs, ["-l", "sample.zip"], "", { limits: { maxMembers: 1 } });
  assert.equal(limited.exitCode, 2, limited.stderr);
});

// Recorded Info-ZIP UnZip 6.00 diagnostic for an archive without a complete EOCD.
test("unzip returns status 9 when the end record is missing", async () => {
  const fs = await fixture([{ name: "file", body: "ok" }]);
  const bytes = zip([{ name: "file", body: "ok" }]);
  const stderr = "[sample.zip]\n"
    + "  End-of-central-directory signature not found.  Either this file is not\n"
    + "  a zipfile, or it constitutes one disk of a multi-part archive.  In the\n"
    + "  latter case the central directory and zipfile comment will be found on\n"
    + "  the last disk(s) of this archive.\n";
  for (const input of [bytes.subarray(0, bytes.length - 22), bytes.subarray(0, bytes.length - 8), Buffer.from("not a zip"), new Uint8Array()]) {
    await writeFuseFile(fs, "/work/sample.zip", input);
    for (const [args, stdout] of [
      [["-p", "sample.zip"], ""],
      [["-qq", "sample.zip"], ""],
      [["sample"], heading],
    ] as const) assert.deepEqual(await run(fs, args), { exitCode: 9, stdout, stderr });
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["sample.zip"]);
  }
});
