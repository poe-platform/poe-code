import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectPng } from "./png.js";
import { outputPath } from "./paths.js";
import { Resources } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
async function invoke(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: readonly string[], input = fixture("old"), options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () { yield input; })(),
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stdout: new Uint8Array(Buffer.concat(chunks)), stderr };
}
function title(bytes: Uint8Array) {
  return inspectPng(bytes, new Resources({ signal })).tags.find(tag => tag.name === "Title")?.value;
}

// Recorded with ExifTool 13.59 (2200871d9cef988051d2a99d67df3bda6cbb30a8).
// Native ExifTool is not invoked by this suite.
test("stdin writes and -o - emit only the edited binary, with no VFS mutations", async t => {
  for (const args of [["-Title=new", "-"], ["-Title=new", "-o", "-", "image.png"]]) {
    const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
    const original = fixture("old");
    await writeFuseFile(fs, "/image.png", original);
    const result = await invoke(fs, args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(title(result.stdout), "new");
    assert.deepEqual(result.stdout.subarray(-12), original.subarray(-12));
    assert.deepEqual(await readFuseFile(fs, "/image.png"), original);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
});

test("empty stdin creates the recorded EXV Artist stream without VFS mutations", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const original = fixture("old");
  await writeFuseFile(fs, "/image.png", original);
  const before = await readFuseDirectory(fs, "/");
  const expected = "ff014578697632ffe100344578696600004d4d002a000000080002013b0002000000060000002602130003000000010001000000000000416c69636500ffd9";
  const sdk = createExiftoolArguments({ files: ["-"], assignments: [{ name: "Artist", operation: "set", value: "Alice" }] }, { signal }).args;
  for (const args of [["-Artist=Alice", "-"], sdk]) {
    const result = await invoke(fs, args, new Uint8Array());
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdout).toString("hex"), expected);
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
    assert.deepEqual(await readFuseFile(fs, "/image.png"), original);
  }
});

test("empty named writes report failure counts while empty stdin extraction has no summary", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await writeFuseFile(fs, "/empty.png", new Uint8Array());
  const before = await readFuseDirectory(fs, "/");
  for (const args of [["-Artist=Alice", "empty.png"], ["-Artist", "-"]]) {
    const result = await invoke(fs, args, new Uint8Array());
    assert.equal(result.exitCode, 1);
    assert.equal(new TextDecoder().decode(result.stdout), args[0] === "-Artist=Alice" ? "    0 image files updated\n    1 files weren't updated due to errors\n" : "");
    assert.equal(result.stderr, "Error: File is empty - " + args[1] + "\n");
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
    assert.equal((await readFuseFile(fs, "/empty.png")).length, 0);
  }
});

test("empty stdin EXV creation admits the complete binary output before publication", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  let writes = 0;
  const context = {
    command: "exiftool", args: ["-Artist=Alice", "-"], fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
  };
  await assert.rejects(async () => createExiftoolCommand({ limits: { maxOutputBytes: 62 } }).execute(context), /output budget/);
  assert.equal(writes, 0);
  assert.equal((await readFuseDirectory(fs, "/")).length, 0);
  const result = await invoke(fs, context.args, new Uint8Array(), { limits: { maxInputBytes: 0, maxOutputBytes: 63 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.length, 63);
  assert.equal(result.stderr, "");
});

test("typed stdin writes publish to a VFS file and report creation on stderr", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const args = createExiftoolArguments({ files: ["-"], destination: "edited.png", assignments: [{ name: "Title", operation: "set", value: "new" }] }, { signal }).args;
  const result = await invoke(fs, args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr, "    1 image files created\n");
  assert.equal(title(await readFuseFile(fs, "/edited.png")), "new");
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});

test("multi-file output creates directories and expands file, extension and copy formats", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await writeFuseFile(fs, "/one.png", fixture("old"));
  await writeFuseFile(fs, "/two.png", fixture("old"));
  for (const [destination, files, names, count] of [
    ["copies/", ["one.png", "two.png"], ["copies/one.png", "copies/two.png"], 1],
    ["formats/%f%-c.%e", ["one.png", "one.png"], ["formats/one.png", "formats/one-1.png"], 1],
    ["%d%f-edited.%e", ["copies/one.png", "copies/two.png"], ["copies/one-edited.png", "copies/two-edited.png"], 0],
  ] as const) {
    const result = await invoke(fs, ["-Title=new", "-o", destination, ...files]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(result.stdout), (count ? "    1 directories created\n" : "") + "    2 image files created\n");
    for (const name of names) assert.equal(title(await readFuseFile(fs, "/" + name)), "new");
  }
  for (const name of ["one.png", "two.png"]) assert.equal(title(await readFuseFile(fs, "/" + name)), "old");
});

for (const [format, names] of [
  ["%f%E", ["Rose.PNG", "Star.PNG"]],
  ["%f%lE", ["Rose.png", "Star.png"]],
  ["%f%e", ["RosePNG", "StarPNG"]],
  ["%F", ["Rose.PNG", "Star.PNG"]],
  ["%lF", ["rose.png", "star.png"]],
  ["%f", ["Rose", "Star"]],
] as const) test(`multi-file output expands ${format} and preserves source bytes`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const originals = [fixture("rose"), fixture("star")];
  const files = ["Rose.PNG", "Star.PNG"];
  for (const [index, file] of files.entries()) await writeFuseFile(fs, "/" + file, originals[index]!);
  await mkdirFusePath(fs, "/out");
  const existing = fixture("existing");
  await writeFuseFile(fs, "/out/keep.png", existing);
  const result = await invoke(fs, ["-o", "out/" + format, ...files]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(result.stdout), "    2 image files copied\n");
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), [...names, "keep.png"].sort());
  for (const [index, file] of files.entries()) {
    assert.deepEqual(await readFuseFile(fs, "/" + file), originals[index]);
    assert.deepEqual(await readFuseFile(fs, "/out/" + names[index]), originals[index]);
  }
  assert.deepEqual(await readFuseFile(fs, "/out/keep.png"), existing);
});

for (const format of ["%F%-c", "%f%-c%E"]) test(`${format} numbers collisions without replacing existing copies`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const original = fixture("source"), existing = fixture("existing");
  await writeFuseFile(fs, "/Rose.PNG", original);
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/out/Rose.PNG", existing);
  const args = createExiftoolArguments({ files: ["Rose.PNG"], destination: "out/" + format }, { signal }).args;
  const result = await invoke(fs, args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const destination = format === "%F%-c" ? "Rose.PNG-1" : "Rose-1.PNG";
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["Rose.PNG", destination].sort());
  assert.deepEqual(await readFuseFile(fs, "/out/" + destination), original);
  assert.deepEqual(await readFuseFile(fs, "/out/Rose.PNG"), existing);
  assert.deepEqual(await readFuseFile(fs, "/Rose.PNG"), original);
});

test("full-basename formatting admits work and scratch before expansion", () => {
  for (const format of ["%F", "%lF", "%E", "%lE"]) {
    for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }]) {
      assert.throws(() => outputPath(format, "Rose.PNG", 0, new Resources({ signal, ...limits })), /budget exceeded/);
    }
  }
});

for (const format of ["%4.2c", "%2.4c"]) test(`copy numbering uses both widths in ${format}`, async t => {
  for (const count of [0, 1, 2, 9, 25, 26, 27]) {
    const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
    const original = fixture("source"), existing = fixture("existing");
    await writeFuseFile(fs, "/Rose.PNG", original);
    await mkdirFusePath(fs, "/out");
    const names = Array.from({ length: count }, (_, copy) => "R" + String(copy).padStart(4, "0") + ".png");
    for (const name of names) await writeFuseFile(fs, "/out/" + name, existing);
    const result = await invoke(fs, ["-o", "out/R" + format + ".png", "Rose.PNG"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const destination = "R" + String(count).padStart(4, "0") + ".png";
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), [...names, destination].sort());
    assert.deepEqual(await readFuseFile(fs, "/out/" + destination), original);
    assert.deepEqual(await readFuseFile(fs, "/Rose.PNG"), original);
    for (const name of names) assert.deepEqual(await readFuseFile(fs, "/out/" + name), existing);
  }
});

test("copy numbering admits the larger width before padding", () => {
  for (const format of ["%1000000.2c", "%2.1000000c"]) {
    for (const limits of [{ maxRetainedBytes: 100000 }, { maxWork: 100000 }]) {
      assert.throws(() => outputPath(format, "Rose.PNG", 0, new Resources({ signal, ...limits })), /budget exceeded/);
    }
  }
});

for (const separator of [":", "."]) test(`copy numbering with ${separator} includes zero and skips existing destinations`, async t => {
  for (const count of [0, 1, 2, 9, 25, 26, 27]) {
    const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
    const original = fixture("original"), prior = fixture("prior");
    await writeFuseFile(fs, "/Rose.PNG", original);
    await mkdirFusePath(fs, "/out");
    const occupied = Array.from({ length: count }, (_, index) => "R" + String(index).padStart(3, "0") + ".png");
    for (const name of occupied) await writeFuseFile(fs, "/out/" + name, prior);
    const result = await invoke(fs, ["-o", "out/R%" + separator + "3c.png", "Rose.PNG"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const destination = "R" + String(count).padStart(3, "0") + ".png";
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(), [...occupied, destination].sort());
    assert.deepEqual(await readFuseFile(fs, "/out/" + destination), original);
    assert.deepEqual(await readFuseFile(fs, "/Rose.PNG"), original);
    for (const name of occupied) assert.deepEqual(await readFuseFile(fs, "/out/" + name), prior);
  }
});

for (const format of ["out/R%:3c.png", "out/R%:3c%lE"]) test(`${format} preserves cancellation after a destination collision`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const original = fixture("original"), prior = fixture("prior");
  await writeFuseFile(fs, "/Rose.PNG", original);
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/out/R000.png", prior);
  const controller = new AbortController(), reason = new Error("cancel copy collision");
  const publish = fs.publish!.bind(fs);
  let attempts = 0;
  fs.publish = async (...args) => {
    attempts++;
    try { return await publish(...args); }
    catch (error) { controller.abort(reason); throw error; }
  };
  await assert.rejects(invoke(fs, ["-o", format, "Rose.PNG"], original, undefined, controller.signal), error => error === reason);
  assert.equal(attempts, 1);
  assert.deepEqual(await readFuseFile(fs, "/Rose.PNG"), original);
  assert.deepEqual(await readFuseFile(fs, "/out/R000.png"), prior);
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)), ["R000.png"]);
});

test("existing directories work without trailing slash, and copying needs no assignments", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/copies");
  const original = fixture("old");
  await writeFuseFile(fs, "/one.png", original);
  await writeFuseFile(fs, "/two.png", original);
  const result = await invoke(fs, ["-o", "copies", "one.png", "two.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(result.stdout), "    2 image files copied\n");
  for (const file of ["one.png", "two.png"]) assert.deepEqual(await readFuseFile(fs, "/copies/" + file), original);
});

test("default and replacement writes detach hardlinks while in-place preserves identity", async t => {
  for (const flag of [undefined, "-overwrite_original", "-overwrite_original_in_place"]) {
    const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
    const original = fixture("old");
    await writeFuseFile(fs, "/image.png", original);
    await linkFusePath(fs, "/image.png", "/alias.png");
    const result = await invoke(fs, [...(flag ? [flag] : []), "-Title=new", "image.png"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(result.stdout), "    1 image files updated\n");
    assert.equal(title(await readFuseFile(fs, "/image.png")), "new");
    const inPlace = flag === "-overwrite_original_in_place";
    assert.equal(title(await readFuseFile(fs, "/alias.png")), inPlace ? "new" : "old");
    assert.equal((await statFusePath(fs, "/image.png")).ino === (await statFusePath(fs, "/alias.png")).ino, inPlace);
    if (!flag) assert.deepEqual(await readFuseFile(fs, "/image.png_original"), original);
  }
});

test("multi-file destination collisions retain earlier writes and do not overwrite aliases", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await writeFuseFile(fs, "/one.png", fixture("first"));
  await writeFuseFile(fs, "/two.png", fixture("second"));
  const result = await invoke(fs, ["-Title=new", "-o", "copy.png", "one.png", "two.png"]);
  assert.equal(result.exitCode, 1);
  assert.equal(title(await readFuseFile(fs, "/copy.png")), "new");
  assert.equal(title(await readFuseFile(fs, "/two.png")), "second");
  await symlinkFusePath(fs, "/two.png", "/link.png");
  assert.equal((await invoke(fs, ["-Title=new", "-o", "link.png", "one.png"])).exitCode, 1);
  assert.equal(title(await readFuseFile(fs, "/two.png")), "second");
});

test("stdin writes and filename expansion retain input, output and scratch limits", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const input = fixture("old");
  for (const limits of [{ maxInputBytes: input.length - 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(fs, ["-Title=new", "-"], input, { limits }), /budget/);
  }
  await writeFuseFile(fs, "/one.png", input);
  for (const separator of [".", ":"]) for (const limits of [{ maxRetainedBytes: 100000 }, { maxWork: 100000 }]) {
    await assert.rejects(invoke(fs, ["-Title=new", "-o", "%" + separator + "1000000c", "one.png"], input, { limits }), /budget/);
  }
  assert.deepEqual(await readFuseFile(fs, "/one.png"), input);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});

test("synchronous optimization defers formatted output to the VFS command", () => {
  let wrote = false;
  assert.equal(evalSyncExiftool(undefined, ["-Title=new", "-o", "%f-new.%e", "image.png"], path => path === "image.png" ? fixture("old") : undefined, () => { wrote = true; return true; }), undefined);
  assert.equal(wrote, false);
});

// Compact examples recorded in the pinned upstream -w/-o filename contract.
test("filename formatting follows documented substring, directory and copy-number examples", () => {
  for (const [file, format, copy, expected] of [
    ["Picture-123.jpg", "%7f.txt", 0, "Picture.txt"],
    ["Picture-123.jpg", "%-.4f.out", 0, "Picture.out"],
    ["Picture-123.jpg", "%7f.%-3f", 0, "Picture.123"],
    ["Picture-123a.jpg", "Meta%-3.1f.txt", 0, "Meta123.txt"],
    ["pics/2012/02/image.png", "%2:d", 0, "pics/2012/"],
    ["pics/2012/02/image.png", "%-:1d", 0, "pics/2012/"],
    ["pics/2012/02/image.png", "%:1d", 0, "2012/02/"],
    ["pics/2012/02/image.png", "%1:1d", 0, "2012/"],
    ["pics/2012/02/image.png", "%-1:D", 0, "02"],
    ["/Users/phil/image.png", "%:2d", 0, "phil/"],
    ["image.png", "A%-cZ.txt", 0, "AZ.txt"],
    ["image.png", "A%-cZ.txt", 1, "A-1Z.txt"],
    ["image.png", "B%5c.txt", 1, "B00001.txt"],
    ["image.png", "C%.c.txt", 0, "C0.txt"],
    ["image.png", "D%-.c.txt", 0, "D-0.txt"],
    ["image.png", "E%-.4c.txt", 0, "E-0000.txt"],
    ["image.png", "F%-.4nc.txt", 0, "F-0001.txt"],
    ["image.png", "G%+c.txt", 1, "G_1.txt"],
    ["image.png", "H%-lc.txt", 1, "H-b.txt"],
    ["image.png", "I.%.3uc.txt", 0, "I.AAA.txt"],
    ["Image.PNG", "%%-%uf.%le", 0, "%-IMAGE.png"],
  ] as const) assert.equal(outputPath(format, file, copy, new Resources({ signal })).path, expected);
});

test("stdin to a directory uses the literal stdin filename and preserves binary output on a no-op", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const result = await invoke(fs, ["-Title=new", "-o", "copies/", "-"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr, "    1 directories created\n    1 image files created\n");
  assert.equal(title(await readFuseFile(fs, "/copies/-")), "new");
  const original = fixture();
  const unchanged = await invoke(fs, ["-Title=", "-"], original);
  assert.equal(unchanged.exitCode, 0, unchanged.stderr);
  assert.equal(unchanged.stderr, "");
  assert.deepEqual(unchanged.stdout, original);
});

// ExifTool 13.59 FilenameSPrintf retains the dot before substring/case modifiers.
for (const [file, format, expected] of [
  ["Rose", "%f%E", "Rose"],
  ["Rose.", "%f%E", "Rose."],
  ["Rose.small.png", "%f%uE", "Rose.small.PNG"],
  ["Rose.PNG", "%2E", ".P"],
  ["Rose.PNG", "%.1E", "PNG"],
] as const) test(`dotted extension ${format} expands ${file} to ${expected}`, () => {
  assert.equal(outputPath(format, file, 0, new Resources({ signal })).path, expected);
});
