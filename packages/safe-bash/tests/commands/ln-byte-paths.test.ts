import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource, type ShellValue } from "../../src/contracts/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { Shell } from "../../src/shell/shell.js";

// Map components losslessly onto the UTF-8-only memory backend.
function fixture(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
    mkdir: (parent, name, options) => memory.mkdir!(parent, key(name), options),
    link: (ino, parent, name, options) => memory.link!(ino, parent, key(name), options),
    unlink: (parent, name, options) => memory.unlink!(parent, key(name), options),
    symlink: (parent, name, target, options) => memory.symlink!(parent, key(name), key(target), options),
    readlink: async (...args) => Buffer.from(Buffer.from(await memory.readlink!(...args)).toString(), "hex"),
  };
  delete fs.statChild;
  delete fs.statChildren;
  delete fs.readdirChild;
  delete fs.scanTree;
  return fs;
}

async function run(fs: FuseFileSystem, values: readonly ShellValue[]) {
  const args = createCommandArguments(values);
  const stderr: Uint8Array[] = [];
  const result = await filesystemCommands().find(command => command.name === "ln")!.execute({
    command: "ln", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stderr: Buffer.concat(stderr).toString() };
}

for (const name of [Buffer.from([120, 255]), Buffer.from([120, 254]), Buffer.from("ascii"), Buffer.from("xé")]) {
  for (const sourceOperand of [true, false]) test(`ln preserves ${name.toString("hex")} in ${sourceOperand ? "source" : "destination"}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy?.());
    const raw = new BytePath(Buffer.concat([Buffer.from("/"), name]));
    const source = sourceOperand ? raw : "/source";
    const destination = sourceOperand ? "/output" : raw;
    await writeFuseFile(fs, source, Buffer.from("input\n"));
    await writeFuseFile(fs, "/x�", Buffer.from("unicode\n"));
    const original = await statFusePath(fs, source);
    const neighbor = await statFusePath(fs, "/x�");
    // Independent control: the provider links exactly the requested inode.
    await linkFusePath(fs, source, "/control");
    assert.equal((await statFusePath(fs, "/control")).ino, original.ino);
    const value = shellValueFromBytes(name);
    assert.deepEqual(await run(fs, ["--", sourceOperand ? value : "source", sourceOperand ? "output" : value]), { exitCode: 0, stderr: "" });
    assert.equal((await statFusePath(fs, destination)).ino, original.ino);
    assert.equal(Buffer.from(await readFuseFile(fs, destination)).toString(), "input\n");
    assert.equal((await statFusePath(fs, source)).ino, original.ino);
    assert.equal((await statFusePath(fs, "/x�")).ino, neighbor.ino);
    assert.equal(Buffer.from(await readFuseFile(fs, "/x�")).toString(), "unicode\n");
  });
}

for (const targetOption of ["operand", "-t", "-tattached", "--target-directory=", "--target-directory"]) {
  test(`ln preserves byte basenames and target directories: ${targetOption}`, async t => {
    const fs = fixture();
    t.after(() => fs.destroy?.());
    const directory = Buffer.from([100, 255]);
    const names = [Buffer.from([120, 255]), Buffer.from([120, 254])];
    await mkdirFusePath(fs, new BytePath(Buffer.concat([Buffer.from("/"), directory])));
    await mkdirFusePath(fs, "/d�");
    for (const name of names) await writeFuseFile(fs, new BytePath(Buffer.concat([Buffer.from("/"), name])), name);
    await writeFuseFile(fs, "/x�", Buffer.from("neighbor"));
    const sources = names.map(name => shellValueFromBytes(name));
    const target = shellValueFromBytes(directory);
    const args = targetOption === "operand" ? [...sources, target]
      : targetOption === "-tattached" || targetOption === "--target-directory="
        ? [shellValueFromBytes(Buffer.concat([Buffer.from(targetOption === "-tattached" ? "-t" : targetOption), directory])), ...sources]
        : [targetOption, target, ...sources];
    assert.deepEqual(await run(fs, args), { exitCode: 0, stderr: "" });
    for (const name of names) {
      const source = new BytePath(Buffer.concat([Buffer.from("/"), name]));
      const destination = new BytePath(Buffer.concat([Buffer.from("/"), directory, Buffer.from("/"), name]));
      assert.equal((await statFusePath(fs, destination)).ino, (await statFusePath(fs, source)).ino);
    }
  });
}

test("public Shell ln preserves byte literals and variable operands", async t => {
  const fs = fixture();
  const shell = new Shell({ fs });
  shell.register(filesystemCommands().find(command => command.name === "ln")!);
  t.after(async () => { await shell.dispose(); await fs.destroy?.(); });
  await writeFuseFile(fs, new BytePath(Uint8Array.of(47, 120, 255)), Buffer.from("input"));
  await writeFuseFile(fs, "/x�", Buffer.from("neighbor"));
  const result = await shell.exec("name=$'x\\xff'; ln -- \"$name\" $'x\\xfe'");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal((await statFusePath(fs, new BytePath(Uint8Array.of(47, 120, 254)))).ino,
    (await statFusePath(fs, new BytePath(Uint8Array.of(47, 120, 255)))).ino);
});

test("ln force distinguishes byte names and still rejects replacing the source entry", async t => {
  const fs = fixture();
  t.after(() => fs.destroy?.());
  const source = new BytePath(Uint8Array.of(47, 120, 255));
  const destination = new BytePath(Uint8Array.of(47, 120, 254));
  const sourceValue = shellValueFromBytes(Uint8Array.of(120, 255));
  const destinationValue = shellValueFromBytes(Uint8Array.of(120, 254));
  await writeFuseFile(fs, source, Buffer.from("source"));
  await writeFuseFile(fs, destination, Buffer.from("old"));
  await writeFuseFile(fs, "/x�", Buffer.from("neighbor"));
  const original = await statFusePath(fs, source);
  assert.equal((await run(fs, ["-f", sourceValue, sourceValue])).exitCode, 1);
  assert.equal((await statFusePath(fs, source)).ino, original.ino);
  assert.deepEqual(await run(fs, ["-f", sourceValue, destinationValue]), { exitCode: 0, stderr: "" });
  assert.equal((await statFusePath(fs, destination)).ino, original.ino);
  assert.equal(Buffer.from(await readFuseFile(fs, "/x�")).toString(), "neighbor");
});

test("ln logical source resolution retains canonical filename bytes", async t => {
  const fs = fixture();
  t.after(() => fs.destroy?.());
  const source = new BytePath(Uint8Array.of(47, 120, 255));
  await writeFuseFile(fs, source, Buffer.from("source"));
  await writeFuseFile(fs, "/x�", Buffer.from("neighbor"));
  await symlinkFusePath(fs, source.bytes(), "/alias");
  assert.deepEqual(await run(fs, ["-L", "alias", "output"]), { exitCode: 0, stderr: "" });
  assert.equal((await statFusePath(fs, "/output")).ino, (await statFusePath(fs, source)).ino);
});

test("ln reports a missing byte source without linking its Unicode neighbor", async t => {
  const fs = fixture();
  t.after(() => fs.destroy?.());
  await writeFuseFile(fs, "/x�", Buffer.from("neighbor"));
  const result = await run(fs, [shellValueFromBytes(Uint8Array.of(120, 255)), "output"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOENT/u);
  await assert.rejects(statFusePath(fs, "/output"), { code: "ENOENT" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/x�")).toString(), "neighbor");
});
