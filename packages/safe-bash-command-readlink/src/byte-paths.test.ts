import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createReadlinkCommand } from "./index.js";

// GNU coreutils 9.10 treats names and stored link targets as bytes, not UTF-8.
for (const mode of ["", "-f", "-e", "-m"]) {
 test(`readlink ${mode} preserves filename and target bytes`, async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = {
   ...backing,
   async lookup(parent: Parameters<typeof backing.lookup>[0], name: Uint8Array, options?: Parameters<typeof backing.lookup>[2]) {
    const translated = name.length === 1 && name[0] === 0xff ? "raw-link"
     : name.length === 1 && name[0] === 0xfe ? "raw-target" : undefined;
    return backing.lookup(parent, translated ? new TextEncoder().encode(translated) : name, options);
   },
   async readlink(ino: Parameters<typeof backing.readlink>[0], options?: Parameters<typeof backing.readlink>[1]) {
    const target = await backing.readlink(ino, options);
    const text = new TextDecoder().decode(target);
    return text === "raw-target" ? Uint8Array.of(0xfe) : text === "/raw-target" ? Uint8Array.of(47, 0xfe) : target;
   },
  };
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/raw-target", new Uint8Array());
  await symlinkFusePath(fs, "raw-target", "/raw-link");
  await symlinkFusePath(fs, "/raw-target", "/work/link");
  await symlinkFusePath(fs, "neighbor", "/�");
  await writeFuseFile(fs, "/neighbor", new Uint8Array());
  try {
  for (const operand of [Uint8Array.of(47, 0xff), new TextEncoder().encode("link"), new TextEncoder().encode("/�")]) {
   const values = createCommandArguments([...(mode ? [mode] : []), "--", shellValueFromBytes(operand)]);
   const stdout: number[] = [], stderr: number[] = [];
    const result = await createReadlinkCommand().execute({
     command: "readlink", args: values.args, argumentValues: values, cwd: "/work", env: {},
     fs, stdin: toByteSource(""), signal: new AbortController().signal,
     stdout: { async write(bytes) { stdout.push(...bytes); } },
     stderr: { async write(bytes) { stderr.push(...bytes); } },
    });
    assert.equal(result.exitCode, 0);
    const expected = operand[1] === 0xef ? [...new TextEncoder().encode("neighbor")] : [0xfe];
    assert.deepEqual(stdout, [...(mode || operand[0] !== 47 ? [47] : []), ...expected, 10]);
    assert.deepEqual(stderr, []);
  }
  } finally { await fs.destroy(); }
 });
}

for (const mode of ["-f", "-e", "-m"]) {
 test(`readlink ${mode} handles missing byte names without aliasing replacement characters`, async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = { ...backing, async lookup(parent: Parameters<typeof backing.lookup>[0], name: Uint8Array, options?: Parameters<typeof backing.lookup>[2]) {
   return backing.lookup(parent, name.length === 1 && name[0] === 0xff ? new TextEncoder().encode("absent") : name, options);
  } };
  const values = createCommandArguments([mode, shellValueFromBytes(Uint8Array.of(0xff))]);
  const stdout: number[] = [], stderr: number[] = [];
  try {
   const result = await createReadlinkCommand().execute({
    command: "readlink", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(...bytes); } },
    stderr: { async write(bytes) { stderr.push(...bytes); } },
   });
   assert.equal(result.exitCode, mode === "-e" ? 1 : 0);
   assert.deepEqual(stdout, mode === "-e" ? [] : [47, 0xff, 10]);
   assert.deepEqual(stderr, []);
  } finally { await fs.destroy(); }
 });
}

for (const [flag, suffix] of [["-n", []], ["-z", [0]]] as const) {
 test(`readlink ${flag} preserves raw targets and output terminators`, async () => {
  const backing = createMemoryFuseFileSystem();
  await symlinkFusePath(backing, "target", "/link");
  const fs = { ...backing, async readlink() { return Uint8Array.of(0xff, 0xfe); } };
  const values = createCommandArguments([flag, "/link"]);
  const stdout: number[] = [], stderr: number[] = [];
  try {
   const result = await createReadlinkCommand().execute({
    command: "readlink", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(...bytes); } },
    stderr: { async write(bytes) { stderr.push(...bytes); } },
   });
   assert.equal(result.exitCode, 0);
   assert.deepEqual(stdout, [0xff, 0xfe, ...suffix]);
   assert.deepEqual(stderr, []);
  } finally { await backing.destroy(); }
 });
}

test("readlink rejects oversized byte operands before filesystem access", async () => {
 const backing = createMemoryFuseFileSystem();
 let lookups = 0;
 const fs = { ...backing, async lookup(...args: Parameters<typeof backing.lookup>) { lookups++; return backing.lookup(...args); } };
 const values = createCommandArguments([shellValueFromBytes(Uint8Array.of(0xff, 0xfe))]);
 const stdout: number[] = [];
 try {
  const result = await createReadlinkCommand({ limits: { maxArgumentBytes: 1 } }).execute({
   command: "readlink", args: values.args, argumentValues: values, cwd: "/", env: {},
   fs, stdin: toByteSource(""), signal: new AbortController().signal,
   stdout: { async write(bytes) { stdout.push(...bytes); } }, stderr: { async write() {} },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(lookups, 0);
  assert.deepEqual(stdout, []);
 } finally { await backing.destroy(); }
});
