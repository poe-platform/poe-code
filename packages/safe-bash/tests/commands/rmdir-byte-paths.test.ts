import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, rmdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource, type ShellValue } from "../../src/contracts/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";

// Encode components in the UTF-8 memory backend without losing filename identity.
function fixture(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
    mkdir: (parent, name, options) => memory.mkdir!(parent, key(name), options),
    rmdir: (parent, name, options) => memory.rmdir!(parent, key(name), options),
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  return fs;
}

async function run(fs: FuseFileSystem, values: readonly ShellValue[]) {
  const args = createCommandArguments(values);
  const stderr: Uint8Array[] = [];
  const result = await filesystemCommands().find(command => command.name === "rmdir")!.execute({
    command: "rmdir", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stderr: Buffer.concat(stderr).toString() };
}

// Recorded GNU coreutils expectations: status 0, only the requested name removed.
for (const name of [Uint8Array.of(120, 255), Uint8Array.of(120, 254), Buffer.from("ascii"), Buffer.from("xé")]) {
  for (const neighbor of [false, true]) test(`rmdir preserves ${Buffer.from(name).toString("hex")} with neighbor=${neighbor}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy?.());
    const path = new BytePath(Buffer.concat([Buffer.from("/"), name]));
    await mkdirFusePath(fs, path);
    if (neighbor) await mkdirFusePath(fs, "/x�");
    assert.equal((await statFusePath(fs, path)).type, "directory");
    // Independently prove the provider can remove this exact byte name.
    await rmdirFusePath(fs, path);
    await mkdirFusePath(fs, path);
    assert.deepEqual(await run(fs, ["--", shellValueFromBytes(name)]), { exitCode: 0, stderr: "" });
    await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
    if (neighbor) assert.equal((await statFusePath(fs, "/x�")).type, "directory");
  });
}

test("rmdir keeps distinct operands that decode to the same text", async t => {
  const fs = fixture();
  t.after(() => fs.destroy?.());
  const names = [Uint8Array.of(255), Uint8Array.of(254)];
  for (const name of names) await mkdirFusePath(fs, new BytePath(Buffer.concat([Buffer.from("/"), name])));
  await mkdirFusePath(fs, "/�");
  assert.deepEqual(await run(fs, names.map(name => shellValueFromBytes(name))), { exitCode: 0, stderr: "" });
  for (const name of names) await assert.rejects(statFusePath(fs, new BytePath(Buffer.concat([Buffer.from("/"), name]))), { code: "ENOENT" });
  assert.equal((await statFusePath(fs, "/�")).type, "directory");
});

for (const rawIsDirectory of [false, true]) test(`rmdir checks the byte operand type: directory=${rawIsDirectory}`, async t => {
  const fs = fixture();
  t.after(() => fs.destroy?.());
  const path = new BytePath(Uint8Array.of(47, 255));
  await mkdirFusePath(fs, rawIsDirectory ? path : "/�");
  await writeFuseFile(fs, rawIsDirectory ? "/�" : path, new Uint8Array());
  const result = await run(fs, [shellValueFromBytes(Uint8Array.of(255))]);
  assert.equal(result.exitCode, rawIsDirectory ? 0 : 1, result.stderr);
  if (rawIsDirectory) await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
  else {
    assert.match(result.stderr, /ENOTDIR/u);
    assert.equal((await statFusePath(fs, path)).type, "file");
  }
  assert.equal((await statFusePath(fs, "/�")).type, rawIsDirectory ? "file" : "directory");
});

test("rmdir preserves byte parents and nonempty-directory semantics", async t => {
  const fs = fixture();
  t.after(() => fs.destroy?.());
  const parent = new BytePath(Uint8Array.of(47, 255));
  const child = Uint8Array.of(255, 47, 254);
  await mkdirFusePath(fs, new BytePath(Buffer.concat([Buffer.from("/"), child])), { recursive: true });
  await mkdirFusePath(fs, "/�/�", { recursive: true });
  const operand = shellValueFromBytes(Uint8Array.of(255));
  assert.match((await run(fs, [operand])).stderr, /ENOTEMPTY/u);
  assert.deepEqual(await run(fs, ["--ignore-fail-on-non-empty", operand]), { exitCode: 0, stderr: "" });
  assert.deepEqual(await run(fs, ["-p", shellValueFromBytes(child)]), { exitCode: 0, stderr: "" });
  await assert.rejects(statFusePath(fs, parent), { code: "ENOENT" });
  assert.equal((await statFusePath(fs, "/�/�")).type, "directory");
});
