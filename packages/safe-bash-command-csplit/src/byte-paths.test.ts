import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes, type ShellValue } from "safe-bash-contracts/value";
import { createCsplitCommand, type CsplitCommandsOptions } from "./index.js";

// The memory backend requires UTF-8. Model a byte-capable root directory by
// storing each exact name under its hex spelling; retained I/O and cleanup are real.
function byteFileSystem(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => new TextEncoder().encode(Buffer.from(name).toString("hex"));
  return {
    ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
}

const input = new TextEncoder().encode("a\nb\n");

async function run(fs: FuseFileSystem, args: ShellValue[], options: CsplitCommandsOptions = {}, cwd = "/") {
  const argumentValues = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createCsplitCommand(options).execute({
    command: "csplit", args: argumentValues.args, argumentValues, fs, cwd, env: {},
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

// SafeFS's BytePath contract preserves non-NUL Unix filename bytes. Splitting
// a\nb\n before line 2 produces two 2-byte files and prints 2\n2\n.
for (const fixture of [
  { name: "input operand", file: [255], prefix: [112], suffix: [37, 100], output: [112] },
  { name: "output prefix", file: [105], prefix: [255], suffix: [37, 100], output: [255] },
  { name: "rendered suffix", file: [105], prefix: [112], suffix: [255, 37, 100], output: [112, 255] },
]) {
  test(`csplit preserves byte paths in the ${fixture.name}`, async () => {
    const fs = byteFileSystem();
    await writeFuseFile(fs, new BytePath(Uint8Array.of(47, ...fixture.file)), input);
    const result = await run(fs, ["-f", shellValueFromBytes(Uint8Array.from(fixture.prefix)), "-b",
      shellValueFromBytes(Uint8Array.from(fixture.suffix)), shellValueFromBytes(Uint8Array.from(fixture.file)), "2"]);
    assert.deepEqual(result, { exitCode: 0, stdout: "2\n2\n", stderr: "" });
    for (const index of [0, 1]) {
      assert.deepEqual(await readFuseFile(fs, new BytePath(Uint8Array.of(47, ...fixture.output, 48 + index))), input.slice(index * 2, index * 2 + 2));
    }
    assert.deepEqual(await readFuseFile(fs, new BytePath(Uint8Array.of(47, ...fixture.file))), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 3);
  });
}

test("csplit preserves Unicode paths relative to a Unicode working directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/é");
  await writeFuseFile(fs, "/é/entrée", input);
  assert.deepEqual(await run(fs, ["-f", "résultat", "entrée", "2"], {}, "/é"), { exitCode: 0, stdout: "2\n2\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/é/résultat00"), input.slice(0, 2));
  assert.deepEqual(await readFuseFile(fs, "/é/résultat01"), input.slice(2));
});

test("csplit protects a byte-named input from output overwrite", async () => {
  const fs = byteFileSystem();
  const path = new BytePath(Uint8Array.of(47, 255, 48, 48));
  await writeFuseFile(fs, path, input);
  const result = await run(fs, ["-f", shellValueFromBytes(Uint8Array.of(255)), shellValueFromBytes(path.bytes()), "2"]);
  assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: "csplit: output would overwrite the input file\n" });
  assert.deepEqual(await readFuseFile(fs, path), input);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});

test("csplit cleans up byte-named outputs when the file quota is exceeded", async () => {
  const fs = byteFileSystem();
  assert.deepEqual(await run(fs, ["-f", shellValueFromBytes(Uint8Array.of(255)), "-", "2"], { limits: { maxFiles: 1 } }),
    { exitCode: 1, stdout: "2\n", stderr: "csplit: output file count limit exceeded\n" });
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("csplit counts raw output bytes and rejects NUL before creating files", async () => {
  for (const fixture of [
    { prefix: [255], limits: { maxPathBytes: 2 }, message: "output filename bytes limit exceeded" },
    { prefix: [255, 0], limits: {}, message: "NUL is not supported in arguments" },
  ]) {
    const fs = byteFileSystem();
    assert.deepEqual(await run(fs, ["-f", shellValueFromBytes(Uint8Array.from(fixture.prefix)), "-", "2"], { limits: fixture.limits }),
      { exitCode: 1, stdout: "", stderr: `csplit: ${fixture.message}\n` });
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
});


test("csplit preserves UTF-8-only backend restrictions without replacing names", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/�00", input);
  const result = await run(fs, ["-f", shellValueFromBytes(Uint8Array.of(255)), "-", "2"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Operation not supported/);
  assert.deepEqual(await readFuseFile(fs, "/�00"), input);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});
