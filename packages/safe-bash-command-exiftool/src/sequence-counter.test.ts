import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createExiftoolCommand } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { outputPath } from "./paths.js";
import { Resources } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

async function invoke(fs: ReturnType<typeof createMemoryFuseFileSystem>, format: string, files: readonly string[], signal = new AbortController().signal) {
  let stdout = "", stderr = "";
  const args = createExiftoolArguments({ files, destination: "out/" + format }, { signal }).args;
  const result = await createExiftoolCommand().execute({
    command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// ExifTool 13.59, 2200871d9cef988051d2a99d67df3bda6cbb30a8:
// documented %C examples and NextUnusedFilename sequence/collision rules.
for (const [format, names] of [
  ["%C%f.png", ["0Rose.png", "1Star.png"]],
  ["%f-%10C.png", ["Rose-10.png", "Star-11.png"]],
  ["%57.4C%f.png", ["0057Rose.png", "0058Star.png"]],
  ["%+C%f.png", ["0Rose.png", "1Star.png"]],
  ["%.3nC%f.png", ["001Rose.png", "002Star.png"]],
  ["%25.3lC%f.png", ["aazRose.png", "aaaStar.png"]],
  ["%25.3uC%f.png", ["AAZRose.png", "AAAStar.png"]],
] as const) test(`${format} sequences distinct files and restarts for each invocation`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const files = ["Rose.PNG", "Star.PNG"], originals = [fixture("rose"), fixture("star")];
  for (const [index, file] of files.entries()) await writeFuseFile(fs, "/" + file, originals[index]!);
  for (const prefix of ["", "again-"]) {
    await mkdirFusePath(fs, "/out", { recursive: true });
    const existing = fixture("existing");
    await writeFuseFile(fs, "/out/keep.png", existing);
    const result = await invoke(fs, prefix + format, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "    2 image files copied\n");
    for (const [index, file] of files.entries()) {
      assert.deepEqual(await readFuseFile(fs, "/" + file), originals[index]);
      assert.deepEqual(await readFuseFile(fs, "/out/" + prefix + names[index]), originals[index]);
    }
    assert.deepEqual(await readFuseFile(fs, "/out/keep.png"), existing);
  }
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(),
    [...names, ...names.map(name => "again-" + name), "keep.png"].sort());
});

test("directory sequences resume per source directory while global sequences continue", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const files = ["a/Rose.PNG", "b/Star.PNG", "a/Jet.PNG"];
  for (const directory of ["a", "b", "out"]) await mkdirFusePath(fs, "/" + directory);
  for (const file of files) await writeFuseFile(fs, "/" + file, fixture(file));
  const result = await invoke(fs, "%C-%-10.2C-%f.png", files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const names = ["0-10-Rose.png", "1-10-Star.png", "2-11-Jet.png"];
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), names.sort());
  for (const [index, file] of files.entries()) {
    assert.deepEqual(await readFuseFile(fs, "/out/" + names[index]), fixture(file));
    assert.deepEqual(await readFuseFile(fs, "/" + file), fixture(file));
  }
});

for (const [format, names, exitCode] of [
  ["%C%f.png", ["1Star.png"], 1],
  ["%:C%f.png", ["1Rose.png", "2Star.png"], 0],
  ["%C%f%-c.png", ["0Rose-1.png", "1Star.png"], 0],
] as const) test(`${format} keeps sequence and collision numbering separate`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const original = fixture("source"), existing = fixture("existing");
  await mkdirFusePath(fs, "/out");
  for (const file of ["Rose.PNG", "Star.PNG"]) await writeFuseFile(fs, "/" + file, original);
  await writeFuseFile(fs, "/out/0Rose.png", existing);
  const result = await invoke(fs, format, ["Rose.PNG", "Star.PNG"]);
  assert.equal(result.exitCode, exitCode, result.stderr);
  if (!exitCode) assert.equal(result.stderr, "");
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["0Rose.png", ...names].sort());
  for (const name of names) assert.deepEqual(await readFuseFile(fs, "/out/" + name), original);
  for (const file of ["Rose.PNG", "Star.PNG"]) assert.deepEqual(await readFuseFile(fs, "/" + file), original);
  assert.deepEqual(await readFuseFile(fs, "/out/0Rose.png"), existing);
});

test("sequence padding admits work and scratch before allocating", t => {
  const padding = t.mock.method(String.prototype, "padStart");
  for (const limits of [{ maxWork: 1000 }, { maxRetainedBytes: 1000 }]) {
    assert.throws(() => outputPath("%57.1000000C", "Rose.PNG", 0, new Resources({ signal: new AbortController().signal, ...limits })), /budget/);
  }
  assert.equal(padding.mock.callCount(), 0);
});

test("sequence collision cancellation preserves originals and existing copies", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const original = fixture("source"), existing = fixture("existing");
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/Rose.PNG", original);
  await writeFuseFile(fs, "/out/0Rose.png", existing);
  const controller = new AbortController(), reason = new Error("cancel sequence collision");
  const publish = fs.publish!.bind(fs);
  let attempts = 0;
  fs.publish = async (...args) => {
    try { return await publish(...args); }
    finally { attempts++; controller.abort(reason); }
  };
  await assert.rejects(invoke(fs, "%:C%f.png", ["Rose.PNG"], controller.signal), error => error === reason);
  assert.equal(attempts, 1);
  assert.deepEqual(await readFuseFile(fs, "/Rose.PNG"), original);
  assert.deepEqual(await readFuseFile(fs, "/out/0Rose.png"), existing);
  assert.equal((await readFuseDirectory(fs, "/out")).length, 1);
});
