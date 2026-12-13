import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import * as entry from "../../src/index.js";

test("legacy encodings and UTF-32 work through byte pipelines", async () => {
  const fs = entry.createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new entry.Shell({ fs: fs, cwd: "/work" }).use(entry.agentCommands());
  try {
    for (const [script, stdout] of [
      [String.raw`printf '\x93hi\x94\n' | iconv -f windows-1252 -t utf-8`, "“hi”\n"],
      [String.raw`printf 'hi\n' | iconv -f utf-8 -t utf-32 | od -An -tx1`, " ff fe 00 00 68 00 00 00 69 00 00 00 0a 00 00 00\n"],
    ]) {
      const result = await shell.exec(script!);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
    }
  } finally { await shell.dispose(); }
});

test("UTF-8 locale transliteration succeeds in a shell pipeline", async () => {
  const fs = entry.createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new entry.Shell({ fs: fs, cwd: "/work" }).use(entry.agentCommands());
  try {
    const result = await shell.exec('printf \'café ü\\n\' | LC_ALL=C.UTF-8 iconv -f utf-8 -t ascii//TRANSLIT; echo "rc=$?"');
    assert.equal(result.stdout, "cafe u\nrc=0\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  } finally { await shell.dispose(); }
});

test("the default public preset registers iconv and exposes its factories", () => {
  const names = entry.createAgentCommands().map(command => command.name);
  assert.deepEqual(names.filter(name => name === "iconv"), ["iconv"]);
  for (const name of ["createIconvCommand", "createIconvCommands", "iconvCommands"]) assert.ok(name in entry, `Missing public export: ${name}`);
});

test("saved iconv VFS workflow roundtrips UTF-8 through UTF-16LE and Latin-1", async () => {
  const fs = entry.createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  const input = encoder.encode("A\0éÿ\n");
  const source = encoder.encode('iconv -f UTF-8 -t UTF-16LE "$1" > utf16.bin || exit "$?"\niconv -f UTF-16LE -t Latin1 utf16.bin > latin1.bin || exit "$?"\niconv -f Latin1 -t UTF-8 latin1.bin\n');
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/saved.sh", source);
  await writeFuseFile(fs, "/work/input.bin", input);
  const shell = new entry.Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(entry.agentCommands());
  try {
    const result = await shell.exec("sh saved.sh input.bin");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdoutBytes, input);
    assert.equal(result.stderrBytes.length, 0);
    assert.deepEqual(await readFuseFile(fs, "/work/utf16.bin"), Uint8Array.of(65, 0, 0, 0, 233, 0, 255, 0, 10, 0));
    assert.deepEqual(await readFuseFile(fs, "/work/latin1.bin"), Uint8Array.of(65, 0, 233, 255, 10));
    assert.deepEqual(await readFuseFile(fs, "/work/input.bin"), input);
    assert.deepEqual(await readFuseFile(fs, "/work/saved.sh"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(item => new TextDecoder().decode(item.name)).sort(), ["input.bin", "latin1.bin", "saved.sh", "utf16.bin"]);
  } finally { await shell.dispose(); }
});

test("saved C transliteration workflow keeps raw NUL and exact expansion bytes", async () => {
  const fs = entry.createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  const input = encoder.encode("éß€\0㎯\n");
  const expected = encoder.encode("?ssEUR\0rad/s^2\n");
  const source = encoder.encode('iconv -f UTF-8 -t ASCII//TRANSLIT "$1" > "$2" || exit "$?"\ncat "$2"\n');
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/saved.sh", source);
  await writeFuseFile(fs, "/work/input.bin", input);
  const shell = new entry.Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(entry.agentCommands());
  try {
    const result = await shell.exec("sh saved.sh input.bin converted.bin");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdoutBytes, expected);
    assert.equal(result.stderrBytes.length, 0);
    assert.deepEqual(await readFuseFile(fs, "/work/converted.bin"), expected);
    assert.deepEqual(await readFuseFile(fs, "/work/input.bin"), input);
    assert.deepEqual(await readFuseFile(fs, "/work/saved.sh"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(item => new TextDecoder().decode(item.name)).sort(), ["converted.bin", "input.bin", "saved.sh"]);
  } finally { await shell.dispose(); }
});

test("the aggregate forwards iconv limits without nested replacement", async () => {
  assert.throws(() => entry.createAgentCommands({ iconv: { limits: { maxInputBytes: 0 } } }), RangeError);
  const options = { limits: { maxArguments: 1 } };
  Object.defineProperty(options, "replace", { enumerable: true, get() { throw new Error("Unexpected nested replace"); } });
  const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()) }).use(entry.agentCommands({ iconv: options }));
  try {
    const result = await shell.exec("iconv -f UTF-8");
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { status: 1, stdout: "", stderr: "iconv: argument count limit exceeded\n" });
  } finally { await shell.dispose(); }
});

test("public root and command subpath share iconv factory identity", async () => {
  assert.equal(typeof entry.createIconvCommand, "function");
  const subpath = await import("../../src/commands/iconv/index.js");
  assert.equal(entry.createIconvCommand, subpath.createIconvCommand);
  assert.equal(entry.createIconvCommands, subpath.createIconvCommands);
  assert.equal(entry.iconvCommands, subpath.iconvCommands);
  assert.deepEqual(entry.createIconvCommands().map(command => command.name), ["iconv"]);
  const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()) }).use(entry.iconvCommands());
  try {
    const result = await shell.exec("iconv -f Latin1 -t UTF-8", { stdin: Uint8Array.of(233, 0, 255) });
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(195, 169, 0, 195, 191));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderrBytes.length, 0);
  } finally { await shell.dispose(); }
});

for (const option of ["--from-code", "--to-code"]) test(`iconv rejects missing long encoding arguments: ${option}`, async () => {
  const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()) }).use(entry.agentCommands());
  try {
    const result = await shell.exec(`iconv ${option}`, { stdin: "abc" });
    assert.equal(result.exitCode, 64);
    assert.equal(result.stdoutBytes.length, 0);
    assert.equal(result.stderr, `iconv: option '${option}' requires an argument\n`);
  } finally { await shell.dispose(); }
});
