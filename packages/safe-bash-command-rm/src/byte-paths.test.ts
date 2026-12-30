import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, removeFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource, type ShellValue } from "safe-bash-contracts";
import { createRmCommand, type RmCommandsOptions } from "./index.js";

// Losslessly map byte names onto the UTF-8-only memory backend.
function fixture(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
    mkdir: (parent, name, options) => memory.mkdir!(parent, key(name), options),
    unlink: (parent, name, options) => memory.unlink!(parent, key(name), options),
    rmdir: (parent, name, options) => memory.rmdir!(parent, key(name), options),
    async readdir(...args) {
      const result = await memory.readdir(...args);
      return { ...result, entries: result.entries.map(entry => ({ ...entry, name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
    },
  };
  delete fs.getpath;
  delete fs.statChild;
  delete fs.statChildren;
  delete fs.readdirChild;
  delete fs.scanTree;
  return fs;
}

async function run(fs: FuseFileSystem, values: readonly ShellValue[], stdin = "", options: RmCommandsOptions = {}) {
  const args = createCommandArguments(values);
  const stderr: Uint8Array[] = [];
  const result = await createRmCommand(options).execute({
    command: "rm", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(stdin),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stderr: Buffer.concat(stderr).toString() };
}

for (const flags of ["-r", "-rv", "-ri", "-rI"]) {
  for (const [maxDirectoryEntries, count] of [[0, 1], [1, 2], [0, 0], [1, 1], [2, 2], [undefined, 2], [Infinity, 2]] as const) {
    test(`rm ${flags} honors entry limit ${maxDirectoryEntries} with ${count} files`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy?.());
      await mkdirFusePath(fs, "/batch");
      const files = ["/batch/a", "/batch/b"].slice(0, count);
      for (const file of files) await writeFuseFile(fs, file, Buffer.from("keep"));
      const result = await run(fs, [flags, "batch"], "y\ny\ny\ny\n", {
        limits: maxDirectoryEntries === undefined ? {} : { maxDirectoryEntries },
      });
      if (count > (maxDirectoryEntries ?? Infinity)) {
        assert.equal(result.exitCode, 1, result.stderr);
        assert.match(result.stderr, /EFBIG/u);
        assert.equal((await statFusePath(fs, "/batch")).type, "directory");
        for (const file of files) assert.equal(Buffer.from(await readFuseFile(fs, file)).toString(), "keep");
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        await assert.rejects(statFusePath(fs, "/batch"), { code: "ENOENT" });
      }
    });
  }
}

// Recorded GNU coreutils 9.10 expectations: status 0; only the exact name removed.
for (const name of [Uint8Array.of(120, 255), Uint8Array.of(120, 254), Buffer.from("ascii"), Buffer.from("xé")]) {
  for (const neighbor of [false, true]) test(`rm preserves ${Buffer.from(name).toString("hex")} with neighbor=${neighbor}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy?.());
    const path = new BytePath(Buffer.concat([Buffer.from("/"), name]));
    await writeFuseFile(fs, path, Buffer.from("original\n"));
    await writeFuseFile(fs, "/sentinel", Buffer.from("keep\n"));
    if (neighbor) await writeFuseFile(fs, "/x�", Buffer.from("unicode\n"));
    assert.equal(Buffer.from(await readFuseFile(fs, path)).toString(), "original\n");
    // Qualify removal through the same provider before exercising the command.
    await removeFusePath(fs, path);
    await writeFuseFile(fs, path, Buffer.from("original\n"));
    assert.deepEqual(await run(fs, ["--", shellValueFromBytes(name)]), { exitCode: 0, stderr: "" });
    await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
    if (neighbor) assert.equal(Buffer.from(await readFuseFile(fs, "/x�")).toString(), "unicode\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/sentinel")).toString(), "keep\n");
  });
}

for (const flags of [[], ["-if"], ["-fi"], ["--interactive=always", "--force"], ["--force", "--interactive=always"]]) {
  test(`rm keeps distinct byte operands through options: ${flags.join(" ")}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy?.());
    const names = [Uint8Array.of(255), Uint8Array.of(254)];
    const paths = names.map(name => new BytePath(Buffer.concat([Buffer.from("/"), name])));
    for (const path of paths) await writeFuseFile(fs, path, Buffer.from("original"));
    await writeFuseFile(fs, "/�", Buffer.from("keep"));
    const result = await run(fs, [...flags, ...names.map(name => shellValueFromBytes(name))], "y\ny\n");
    assert.equal(result.exitCode, 0, result.stderr);
    for (const path of paths) await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
    assert.equal(Buffer.from(await readFuseFile(fs, "/�")).toString(), "keep");
  });
}

test("rm force does not select a UTF-8 neighbor when the byte operand is missing", async t => {
  const fs = fixture();
  t.after(() => fs.destroy?.());
  await writeFuseFile(fs, "/�", Buffer.from("keep"));
  assert.deepEqual(await run(fs, ["-f", shellValueFromBytes(Uint8Array.of(255))]), { exitCode: 0, stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/�")).toString(), "keep");
});

for (const flags of [["-r"], ["-rv"], ["-ri"]]) test(`rm ${flags} retains byte names during recursion`, async t => {
  const fs = fixture();
  t.after(() => fs.destroy?.());
  const path = new BytePath(Uint8Array.of(47, 255));
  await mkdirFusePath(fs, path);
  await writeFuseFile(fs, new BytePath(Uint8Array.of(47, 255, 47, 254)), Buffer.from("original"));
  await writeFuseFile(fs, "/�", Buffer.from("keep"));
  const result = await run(fs, [...flags, shellValueFromBytes(Uint8Array.of(255))], "y\ny\ny\n");
  assert.equal(result.exitCode, 0, result.stderr);
  await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/�")).toString(), "keep");
});

for (const limits of [{ maxDirectoryEntries: 0 }, { maxRecursiveDirectoryDepth: 0 }]) {
  test(`rm preserves byte paths when traversal exceeds ${JSON.stringify(limits)}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy?.());
    const parent = new BytePath(Uint8Array.of(47, 255, 47, 254));
    const file = new BytePath(Uint8Array.of(47, 255, 47, 254, 47, 120));
    await mkdirFusePath(fs, parent, { recursive: true });
    await writeFuseFile(fs, file, Buffer.from("keep"));
    const result = await run(fs, ["-rv", shellValueFromBytes(Uint8Array.of(255))], "", { limits });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, limits.maxDirectoryEntries === 0 ? /EFBIG/u : /ELOOP/u);
    assert.equal(Buffer.from(await readFuseFile(fs, file)).toString(), "keep");
  });
}

