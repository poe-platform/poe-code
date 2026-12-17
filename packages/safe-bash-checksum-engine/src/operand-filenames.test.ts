import assert from "node:assert/strict";
import { test } from "node:test";
import { BytePath, createMemoryFuseFileSystem, writeFuseFile, readFuseFile, type FuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { command } from "./index.js";

const emptyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const abcHash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

// GNU coreutils digest.c passes operand bytes unchanged to the filesystem.
for (const mode of ["plain", "tag", "zero", "check"] as const) {
  test(`checksum byte operands preserve filename identity: ${mode}`, async t => {
    const memory = createMemoryFuseFileSystem();
    t.after(() => memory.destroy());
    const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
    const fs: FuseFileSystem = { ...memory,
      lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
      create: (parent, name, options) => memory.create!(parent, key(name), options),
    };
    const names = ["bad\xff", "bad\xfe", "bad\xef\xbf\xbd"];
    const contents = mode === "check"
      ? names.map(name => Buffer.from(`${emptyHash}  ${name}\n`, "latin1"))
      : [new Uint8Array(), Buffer.from("abc"), Buffer.from("wrong file")];
    for (const [index, name] of names.entries()) {
      await writeFuseFile(fs, new BytePath(Buffer.from(`/${name}`, "latin1")), contents[index]!);
    }
    // Both invalid names have the same display text; matching by text is lossy.
    const argumentValues = createCommandArguments([
      ...(mode === "plain" ? [] : [`--${mode}`]), "--",
      ...names.slice(0, 2).map(name => shellValueFromBytes(Buffer.from(name, "latin1"))),
    ]);
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    const result = await command("sha256sum", "sha256", Infinity).execute({
      command: "sha256sum", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
      stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
      signal: new AbortController().signal,
    });
    // In check mode the manifest itself is named with raw bytes, and hashes
    // its own contents: reading it succeeds, but its empty-file digest fails.
    const expected = names.slice(0, 2).map((name, index) => mode === "check"
      ? `${name}: FAILED\n`
      : mode === "tag" ? `SHA256 (${name}) = ${index ? abcHash : emptyHash}\n`
      : `${index ? abcHash : emptyHash}  ${name}${mode === "zero" ? "\0" : "\n"}`).join("");
    assert.equal(Buffer.concat(stdout).toString("latin1"), expected);
    assert.equal(result.exitCode, mode === "check" ? 1 : 0);
    assert.equal(Buffer.concat(stderr).toString(), mode === "check"
      ? "sha256sum: WARNING: 1 computed checksum did NOT match\n".repeat(2) : "");
    for (const [index, name] of names.entries()) {
      assert.deepEqual(await readFuseFile(fs, new BytePath(Buffer.from(`/${name}`, "latin1"))), new Uint8Array(contents[index]!));
    }
  });
}

test("cksum retains byte operands after algorithm option values", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/f", new Uint8Array());
  const lookup = fs.lookup;
  const readNames: string[] = [];
  fs.lookup = (parent, name, options) => {
    readNames.push(Buffer.from(name).toString("hex"));
    return lookup(parent, Buffer.from("f"), options);
  };
  const argumentValues = createCommandArguments(["-a", "crc", "--", shellValueFromBytes(Uint8Array.of(255))]);
  const stdout: Buffer[] = [];
  let stderr = "";
  const result = await command("cksum", "crc", Infinity).execute({
    command: "cksum", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
    stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(stdout).toString("latin1"), "4294967295 0 \xff\n");
  assert.equal(stderr, "");
  assert.deepEqual(readNames, ["ff"]);
});

for (const [label, name, maxArgumentBytes, maxPathBytes, expectedError] of [
  ["Unicode", "café", Infinity, Infinity, ""],
  ["long path", "./".repeat(8193) + "f", Infinity, Infinity, ""],
  ["stdin", "-", Infinity, Infinity, ""],
  ["argument budget", "café", 4, Infinity, "EFBIG"],
  ["filesystem path budget", "./".repeat(9) + "f", Infinity, 16, "ENAMETOOLONG"],
  ["NUL", "f\0", Infinity, Infinity, "EINVAL"],
] as const) {
  test(`checksum byte operands: ${label}`, async t => {
    const fs: FuseFileSystem = { ...createMemoryFuseFileSystem(), pathLimits: { maxPathBytes } };
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/f", new Uint8Array());
    await writeFuseFile(fs, "/café", new Uint8Array());
    const argumentValues = createCommandArguments([shellValueFromBytes(Buffer.from(name))]);
    let stdout = "", stderr = "";
    const result = await command("sha256sum", "sha256", Infinity, maxArgumentBytes).execute({
      command: "sha256sum", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
      stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, expectedError ? 1 : 0);
    assert.equal(stdout, expectedError ? "" : `${emptyHash}  ${name}\n`);
    if (expectedError) assert.ok(stderr.includes(expectedError), stderr);
    else assert.equal(stderr, "");
  });
}
