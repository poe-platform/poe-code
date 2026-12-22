import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { decodeZipEntry, readZipArchive } from "safe-bash-zip-engine/zip-format";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { createZipCommand, type ZipCommandsOptions } from "./index.js";

const encoder = new TextEncoder(), limits = settings({}), signal = new AbortController().signal;
async function run(fs: FuseFileSystem, args: string[], cwd = "/", options: ZipCommandsOptions = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createZipCommand(options).execute({ command: "zip", args: values.args, argumentValues: values, cwd, env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, fs, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, signal });
  return { ...result, stdout, stderr };
}

for (const scratch of [false, true]) for (const move of [false, true]) test(`recursive ZIP retains invalid UTF-8 source bytes, scratch=${scratch}, move=${move}`, async () => {
  const memory = createMemoryFuseFileSystem();
  const dir = await memory.mkdir!(memory.root, encoder.encode("input"), 0o755);
  await memory.forget(dir.ino, 1);
  const rawPath = new BytePath(Uint8Array.from([...encoder.encode("/input/"), 255]));
  await writeFuseFile(memory, "/input/raw", encoder.encode("raw"));
  await writeFuseFile(memory, "/input/é.txt", encoder.encode("unicode"));
  const fs: FuseFileSystem = { ...memory,
    async getattr(...args) { return { ...await memory.getattr(...args), anonymousFiles: scratch }; },
    async lookup(parent, name, options) { const entry = await memory.lookup(parent, name.length === 1 && name[0] === 255 ? encoder.encode("raw") : name, options); return { ...entry, attr: { ...entry.attr, anonymousFiles: scratch } }; },
    async unlink(parent, name, options) { return memory.unlink!(parent, name.length === 1 && name[0] === 255 ? encoder.encode("raw") : name, options); },
    async readdir(...args) { const page = await memory.readdir(...args); return { ...page, entries: page.entries.map(entry => ({ ...entry, name: new TextDecoder().decode(entry.name) === "raw" ? Uint8Array.of(255) : entry.name })) }; },
  };
  const result = await run(fs, [move ? "-qrm" : "-qr", "archive.zip", "input"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const archive = await readZipArchive(await readFuseFile(memory, "/archive.zip"), limits, signal);
  const raw = archive.entries.find(entry => entry.rawName?.at(-1) === 255)!;
  assert.ok(raw);
  assert.equal(raw.flags! & 0x800, 0);
  assert.deepEqual(await collectBytes(decodeZipEntry(raw, limits, signal), { signal }), encoder.encode("raw"));
  assert.ok(archive.entries.some(entry => entry.name === "input/é.txt"));
  if (move) await assert.rejects(statFusePath(fs, rawPath), { code: "ENOENT" });
  else assert.deepEqual(await readFuseFile(fs, rawPath), encoder.encode("raw"));
});

test("DOS names preserve UTF-8 bytes without uppercasing Unicode", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/écho long.txt", encoder.encode("hello"));
  const result = await run(fs, ["-qk", "dos.zip", "écho long.txt"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const entry = (await readZipArchive(await readFuseFile(fs, "/dos.zip"), limits, signal)).entries[0]!;
  assert.equal(entry.name, "éCHOLON.TXT");
  assert.deepEqual(entry.rawName, encoder.encode("éCHOLON.TXT"));
});

// Recorded Info-ZIP 3.0 under C.UTF-8: Unicode listing implies -sf.
for (const smallBuffers of [false, true]) for (const option of ["--show-unicode", "--show-just-unicode", "-su", "-sU"]) test(`Unicode listing ${option}, small buffers=${smallBuffers}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = encoder.encode("hello ordinary zip");
  await writeFuseFile(fs, "/é😀.txt", input);
  const result = await run(fs, [option, "-0", "archive.zip", "é😀.txt"], "/", smallBuffers
    ? { limits: { chunkSize: 512, maxInputMemoryBytes: 512, maxBufferedFileBytes: 128 } } : {});
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "Would Add/Update:\n  é😀.txt\nTotal 1 entries (18 bytes)\n");
  await assert.rejects(statFusePath(fs, "/archive.zip"), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(fs, "/é😀.txt"), input);
});

for (const option of ["--unicode=escape", "-UN=e"]) test(`Unicode display ${option} preserves local creation names and payload`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = encoder.encode("hello ordinary zip");
  await writeFuseFile(fs, "/é😀.txt", input);
  const result = await run(fs, [option, "-0", "archive.zip", "é😀.txt"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "  adding: é😀.txt (stored 0%)\n");
  const original = await readFuseFile(fs, "/archive.zip");
  const archive = await readZipArchive(original, limits, signal);
  assert.equal(archive.entries[0]!.name, "é😀.txt");
  assert.deepEqual(archive.entries[0]!.rawName, encoder.encode("é😀.txt"));
  assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal }), input);
  const listed = await run(fs, ["-sf", option, "archive.zip"]);
  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.equal(listed.stdout, "Archive contains:\n  é😀.txt\nTotal 1 entries (18 bytes)\n");
  assert.deepEqual(await readFuseFile(fs, "/archive.zip"), original);
});

// Recorded Info-ZIP 3.0 under C.UTF-8: escape only the selected Unicode name.
test("Unicode escaping respects local and Unicode listing selection", async () => {
  const { makeZipEntry, writeZipArchive, crc32 } = await import("safe-bash-zip-engine/zip-format");
  const fs = createMemoryFuseFileSystem();
  const input = encoder.encode("ordinary payload");
  const entry = await makeZipEntry("é😀.txt", input, { modified: new Date("2024-01-02T00:00:00Z"), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
  entry.rawName = encoder.encode("local.txt"); entry.flags = 0;
  const unicode = encoder.encode(entry.name), extra = new Uint8Array(9 + unicode.length);
  const view = new DataView(extra.buffer); view.setUint16(0, 0x7075, true); view.setUint16(2, 5 + unicode.length, true); extra[4] = 1; view.setUint32(5, crc32(entry.rawName), true); extra.set(unicode, 9);
  entry.localExtra = entry.centralExtra = extra;
  const original = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  await writeFuseFile(fs, "/archive.zip", original);
  for (const [options, names] of [
    [[], "  local.txt\n"],
    [["--show-unicode"], "  local.txt\n     Escaped Unicode:  #U00e9#L01f600.txt\n"],
    [["--show-just-unicode"], "  #U00e9#L01f600.txt\n"],
    [["-sU"], "  #U00e9#L01f600.txt\n"],
  ] as const) {
    const result = await run(fs, ["-sf", ...options, "--unicode=escape", "archive.zip"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `Archive contains:\n${names}Total 1 entries (16 bytes)\n`);
    assert.deepEqual(await readFuseFile(fs, "/archive.zip"), original);
  }
  const archive = await readZipArchive(await readFuseFile(fs, "/archive.zip"), limits, signal);
  assert.equal(archive.entries[0]!.name, "é😀.txt");
  assert.deepEqual(archive.entries[0]!.rawName, encoder.encode("local.txt"));
  assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal }), input);
});

test("parent source paths work with junk-paths and retain archive traversal protection", async () => {
  const fs = createMemoryFuseFileSystem();
  const directory = await fs.mkdir!(fs.root, encoder.encode("work"), 0o755);
  await fs.forget(directory.ino, 1);
  await writeFuseFile(fs, "/file.txt", encoder.encode("hello"));
  const result = await run(fs, ["-qj", "archive.zip", "../file.txt"], "/work");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await readZipArchive(await readFuseFile(fs, "/work/archive.zip"), limits, signal)).entries[0]!.name, "file.txt");
  const unsafe = await run(fs, ["-q", "unsafe.zip", "../file.txt"], "/work");
  assert.notEqual(unsafe.exitCode, 0);
  await assert.rejects(statFusePath(fs, "/work/unsafe.zip"), { code: "ENOENT" });
});

// Recorded Info-ZIP 3.0: -UN=q fails with status 3; w warns and ignores a
// stale Unicode path checksum; i and n continue without that warning.
for (const mode of ["q", "w", "i", "n"]) test(`Unicode mismatch policy ${mode}`, async () => {
  const { makeZipEntry, writeZipArchive } = await import("safe-bash-zip-engine/zip-format");
  const fs = createMemoryFuseFileSystem();
  const entry = await makeZipEntry("plain.txt", encoder.encode("hello"), { modified: new Date("2024-01-02T00:00:00Z"), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
  entry.flags = 0;
  entry.localExtra = entry.centralExtra = Uint8Array.of(0x75, 0x70, 6, 0, 1, 0, 0, 0, 0, 65);
  const original = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  await writeFuseFile(fs, "/archive.zip", original);
  const result = await run(fs, [`--unicode=${mode}`, "-sf", "archive.zip"]);
  assert.equal(result.exitCode, mode === "q" ? 3 : 0, result.stdout + result.stderr);
  if (mode === "w") assert.match(result.stdout, /zip warning: Unicode does not match path/);
  if (mode === "i" || mode === "n") assert.doesNotMatch(result.stdout, /zip warning/);
  if (mode !== "q") assert.match(result.stdout, /plain.txt/);
  assert.deepEqual(await readFuseFile(fs, "/archive.zip"), original);
});

test("Unicode local-name copy strips conflicting fields and preserves payload", async () => {
  const { makeZipEntry, writeZipArchive, crc32 } = await import("safe-bash-zip-engine/zip-format");
  const fs = createMemoryFuseFileSystem();
  const entry = await makeZipEntry("é.txt", encoder.encode("hello"), { modified: new Date("2024-01-02T00:00:00Z"), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
  entry.rawName = encoder.encode("local.txt"); entry.flags = 0;
  const unicode = encoder.encode(entry.name), extra = new Uint8Array(9 + unicode.length);
  const view = new DataView(extra.buffer); view.setUint16(0, 0x7075, true); view.setUint16(2, 5 + unicode.length, true); extra[4] = 1; view.setUint32(5, crc32(entry.rawName), true); extra.set(unicode, 9);
  entry.localExtra = entry.centralExtra = extra;
  await writeFuseFile(fs, "/archive.zip", await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal));
  const both = await run(fs, ["-sf", "--show-unicode", "archive.zip"]);
  assert.equal(both.exitCode, 0, both.stderr);
  assert.ok(both.stdout.includes("  local.txt\n     Escaped Unicode:  é.txt"), both.stdout);
  const only = await run(fs, ["-sf", "--show-just-unicode", "archive.zip"]);
  assert.equal(only.exitCode, 0, only.stderr);
  assert.ok(only.stdout.includes("  é.txt\n"), only.stdout);
  assert.doesNotMatch(only.stdout, /local.txt/);
  const copied = await run(fs, ["-qU", "--unicode=no", "archive.zip", "--out", "copy.zip"]);
  assert.equal(copied.exitCode, 0, copied.stdout + copied.stderr);
  const archive = await readZipArchive(await readFuseFile(fs, "/copy.zip"), limits, signal);
  assert.equal(archive.entries[0]!.name, "local.txt");
  assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal }), encoder.encode("hello"));
});

test("option listing marks Unicode mode as requiring a value", async () => {
  const result = await run(createMemoryFuseFileSystem(), ["--show-options"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const unicode = result.stdout.split("\n").find(line => line.trim().startsWith("UN "));
  assert.ok(unicode?.includes("req"), unicode);
});
