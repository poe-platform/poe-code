import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createMvCommand, type MvCommandsOptions } from "./index.js";

// Encode components losslessly over the UTF-8-only memory backend.
function fixture(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const hex = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, hex(name), options),
    create: (parent, name, options) => memory.create!(parent, hex(name), options),
    mkdir: (parent, name, mode, options) => memory.mkdir!(parent, hex(name), mode, options),
    unlink: (parent, name, options) => memory.unlink!(parent, hex(name), options),
    rename: (parent, name, target, destination, options) => memory.rename!(parent, hex(name), target, hex(destination), options),
    async readdir(...args) {
      const page = await memory.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
    },
  };
  for (const key of ["statChild", "statChildren", "readdirChild", "scanTree"] as const) Reflect.deleteProperty(fs, key);
  return fs;
}

async function run(fs: FuseFileSystem, args: readonly (string | Uint8Array)[], overrides: Partial<CommandContext> = {}, options: MvCommandsOptions = {}) {
  const values = createCommandArguments(args.map(arg => typeof arg === "string" ? arg : shellValueFromBytes(arg)));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createMvCommand(options).execute({
    command: "mv", args: values.args, argumentValues: values, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr.push(bytes); } }, ...overrides,
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

const content = new TextEncoder().encode("input\n"), neighbor = new TextEncoder().encode("unicode\n");
test("mv strips trailing slashes without decoding source bytes", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  const source = Buffer.from([120, 255]);
  await writeFuseFile(fs, new BytePath(source), content);
  await writeFuseFile(fs, "/x�", neighbor);
  assert.deepEqual(await run(fs, ["--strip-trailing-slashes", Buffer.concat([source, Buffer.from("///")]), "output"]),
    { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/output"), content);
  assert.deepEqual(await readFuseFile(fs, "/x�"), neighbor);
  await assert.rejects(statFusePath(fs, new BytePath(source)), { code: "ENOENT" });
});

test("mv verbose retains operand spelling and trims redundant target slashes", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/source", content);
  await mkdirFusePath(fs, "/dest");
  assert.deepEqual(await run(fs, ["-v", "source", "./dest//"]), { exitCode: 0, stdout: "renamed 'source' -> './dest/source'\n", stderr: "" });
});

for (const name of [Buffer.from([120, 255]), Buffer.from([120, 254]), Buffer.from("xé"), Buffer.from("ascii")]) {
  for (const direction of ["source", "destination"] as const) {
    for (const control of [false, true]) test(`${control ? "filesystem control" : "mv"} preserves ${direction} ${name.toString("hex")}`, async t => {
      const fs = fixture();
      t.after(() => fs.destroy());
      const source = direction === "source" ? name : Buffer.from("source");
      const target = direction === "destination" ? name : Buffer.from("output");
      await writeFuseFile(fs, new BytePath(source), content);
      await writeFuseFile(fs, "/x�", neighbor);
      if (control) await renameFusePath(fs, new BytePath(source), new BytePath(target));
      else assert.deepEqual(await run(fs, [source, target]), { exitCode: 0, stdout: "", stderr: "" });
      assert.deepEqual(await readFuseFile(fs, new BytePath(target)), content);
      assert.deepEqual(await readFuseFile(fs, "/x�"), neighbor);
      await assert.rejects(statFusePath(fs, new BytePath(source)), { code: "ENOENT" });
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString("hex")).sort(), [target.toString("hex"), Buffer.from("x�").toString("hex")].sort());
    });
  }
}

for (const mode of ["operand", "-t", "attached", "long", "-T"]) test(`mv retains byte paths with ${mode} in a relative cwd`, async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  const source = Buffer.from([120, 255]), directory = Buffer.from([100, 254]);
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, new BytePath(Buffer.concat([Buffer.from("/work/"), source])), content);
  await writeFuseFile(fs, "/work/x�", neighbor);
  if (mode !== "-T") await mkdirFusePath(fs, new BytePath(Buffer.concat([Buffer.from("/work/"), directory])));
  const args = mode === "operand" ? [source, directory] : mode === "-t" ? ["-t", directory, source]
    : mode === "attached" ? [Buffer.concat([Buffer.from("-t"), directory]), source]
    : mode === "long" ? [Buffer.concat([Buffer.from("--target-directory="), directory]), source] : ["-T", source, directory];
  assert.deepEqual(await run(fs, args, { cwd: "/work" }), { exitCode: 0, stdout: "", stderr: "" });
  const target = new BytePath(Buffer.concat([Buffer.from("/work/"), directory, ...(mode === "-T" ? [] : [Buffer.from("/"), source])]));
  assert.deepEqual(await readFuseFile(fs, target), content);
  assert.deepEqual(await readFuseFile(fs, "/work/x�"), neighbor);
});

for (const policy of ["simple", "numbered", "existing"]) test(`mv ${policy} backups preserve exact destination names`, async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  const target = Buffer.from([120, 255]);
  await writeFuseFile(fs, "/source", content);
  await writeFuseFile(fs, new BytePath(target), neighbor);
  await writeFuseFile(fs, "/x�", neighbor);
  await writeFuseFile(fs, "/x�.~8~", neighbor);
  await writeFuseFile(fs, new BytePath(Buffer.concat([target, Buffer.from(".~2~")])), neighbor);
  assert.deepEqual(await run(fs, [`--backup=${policy}`, "source", target]), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, new BytePath(target)), content);
  assert.deepEqual(await readFuseFile(fs, new BytePath(Buffer.concat([target, Buffer.from(policy === "simple" ? "~" : ".~3~")]))), neighbor);
  assert.deepEqual(await readFuseFile(fs, "/x�"), neighbor);
  assert.deepEqual(await readFuseFile(fs, "/x�.~8~"), neighbor);
});

test("mv keeps distinct byte sources that share the same decoded display name", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  const a = Buffer.from([120, 255]), b = Buffer.from([120, 254]);
  await writeFuseFile(fs, new BytePath(a), content);
  await writeFuseFile(fs, new BytePath(b), neighbor);
  await writeFuseFile(fs, "/x�", neighbor);
  await mkdirFusePath(fs, "/dest");
  assert.equal((await run(fs, [a, b, "dest"])).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, new BytePath(Buffer.concat([Buffer.from("/dest/"), a]))), content);
  assert.deepEqual(await readFuseFile(fs, new BytePath(Buffer.concat([Buffer.from("/dest/"), b]))), neighbor);
  assert.deepEqual(await readFuseFile(fs, "/x�"), neighbor);
});

test("mv protects colliding byte basenames", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  for (const directory of ["a", "b", "dest"]) await mkdirFusePath(fs, `/${directory}`);
  const name = Buffer.from([120, 255]);
  const source = Buffer.concat([Buffer.from("a/"), name]);
  const later = Buffer.concat([Buffer.from("b/"), name]);
  const target = Buffer.concat([Buffer.from("dest/"), name]);
  await writeFuseFile(fs, new BytePath(source), content);
  await writeFuseFile(fs, new BytePath(later), neighbor);
  const result = await run(fs, [source, later, "dest"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /will not overwrite just-created/);
  assert.deepEqual(await readFuseFile(fs, new BytePath(target)), content);
  assert.deepEqual(await readFuseFile(fs, new BytePath(later)), neighbor);
  await assert.rejects(statFusePath(fs, new BytePath(source)), { code: "ENOENT" });
});

test("mv bounds backup directory scans before renaming byte paths", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  const target = Buffer.from([120, 255]);
  await writeFuseFile(fs, "/source", content);
  await writeFuseFile(fs, new BytePath(target), neighbor);
  const result = await run(fs, ["--backup=numbered", "source", target], {}, { limits: { maxDirectoryEntries: 1 } });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/source"), content);
  assert.deepEqual(await readFuseFile(fs, new BytePath(target)), neighbor);
});
