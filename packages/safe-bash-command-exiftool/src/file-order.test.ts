import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { sortFiles } from "./file-order.js";
import { parseArguments } from "./arguments.js";
import { Resources, exiftoolLimits } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
async function invoke(args: readonly string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, options?: ExiftoolCommandOptions, executionSignal = signal) {
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: executionSignal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// ExifTool 13.59 -fileOrder: explicit filenames, reverse keys, and numeric
// runs padded to twelve digits. Equal keys retain their operand order.
test("file order sorts explicit filenames and preserves caller order without the flag", async () => {
  const fs = createMemoryFuseFileSystem(), png = fixture("Hello");
  for (const file of ["b.png", "a.png", "image10.png", "image2.png"]) await writeFuseFile(fs, "/" + file, png);
  for (const [flags, files, expected] of [
    [[], ["b.png", "a.png"], "b.png\na.png\n"],
    [["-fileOrder", "FileName"], ["b.png", "a.png"], "a.png\nb.png\n"],
    [["-FILEORDER", "-filename"], ["a.png", "b.png"], "b.png\na.png\n"],
    [["-fileOrder", "FileName#"], ["image10.png", "image2.png"], "image2.png\nimage10.png\n"],
  ] as const) {
    const args = ["-q", ...flags, "-s3", "-FileName", ...files];
    assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: expected, stderr: "" });
    const reads: string[] = [];
    assert.equal(evalSyncExiftool(undefined, args, file => { reads.push(file); return png; }), expected);
    assert.deepEqual(reads, expected.trim().split("\n"));
  }
  assert.deepEqual(await readFuseFile(fs, "/a.png"), png);
  assert.deepEqual(await readFuseFile(fs, "/b.png"), png);
});

test("equal filename keys stay stable in either direction and the SDK shares ordering", async () => {
  const fs = createMemoryFuseFileSystem(), png = fixture();
  await writeFuseFile(fs, "/same.png", png);
  const files = ["./same.png", "same.png", "/same.png"];
  for (const fileOrder of ["FileName", "-FileName"] as const) {
    const args = createExiftoolArguments({ files, fileOrder, tags: ["FileName"], format: "json" }, { signal }).args;
    const result = await invoke(args, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout).map((record: { SourceFile: string }) => record.SourceFile), files);
  }
});

test("filename sorting never adds file reads and retains execution limits", async () => {
  const fs = createMemoryFuseFileSystem(), png = fixture();
  for (const file of ["a.png", "b.png"]) await writeFuseFile(fs, "/" + file, png);
  const read = fs.read.bind(fs);
  let bytesRead = 0;
  fs.read = async (...args) => { const bytes = await read(...args); bytesRead += bytes.length; return bytes; };
  const args = ["-fileOrder", "FileName", "-s3", "-FileName", "b.png", "a.png"];
  assert.deepEqual(await invoke(args, fs, { limits: { maxInputBytes: png.length * 2 } }), { exitCode: 0, stdout: "======== a.png\na.png\n======== b.png\nb.png\n    2 image files read\n", stderr: "" });
  assert.equal(bytesRead, png.length * 2);
  for (const limits of [{ maxInputBytes: png.length * 2 - 1 }, { maxRetainedBytes: 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }]) {
    await assert.rejects(invoke(args, fs, { limits }), /budget exceeded/);
  }
  await assert.rejects(invoke(args, fs, { limits: { maxOutputBytes: 1 } }), /output.*exceeded/);
  for (const limits of [{ maxFiles: 1 }, { maxArguments: 5 }]) {
    const result = await invoke(args, fs, { limits });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /count exceeded/);
  }
  await assert.rejects(invoke(args, fs, undefined, AbortSignal.abort(new Error("cancel file order"))), /cancel file order/);
});

test("unsupported sort keys and stdin fail before file access", async () => {
  const fs = createMemoryFuseFileSystem();
  fs.read = async () => { assert.fail("must reject before reading"); };
  for (const args of [
    ["-fileOrder"], ["-fileOrder", "Title", "a.png"], ["-fileOrder", "FileName", "-"],
  ]) {
    const result = await invoke(args, fs);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Missing argument|file order|file ordering/);
  }
});


test("sort scratch and comparison work are cumulative and failure leaves operand order intact", () => {
  const args = ["-fileOrder", "FileName", "b.png", "a.png"];
  const resources = new Resources({ signal });
  sortFiles(parseArguments(args, exiftoolLimits), resources);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"]] as const) {
    const bounded = new Resources({ signal, [limit]: resources.usage[kind] });
    bounded.admit(kind, 1);
    const invocation = parseArguments(args, exiftoolLimits);
    assert.throws(() => sortFiles(invocation, bounded), /budget exceeded/);
    assert.deepEqual(invocation.files, ["b.png", "a.png"]);
  }
  const controller = new AbortController();
  const cancelled = new Resources({ signal: controller.signal });
  const reason = new Error("cancel sorting keys");
  controller.abort(reason);
  const invocation = parseArguments(args, exiftoolLimits);
  assert.throws(() => sortFiles(invocation, cancelled), error => error === reason);
  assert.deepEqual(invocation.files, ["b.png", "a.png"]);
});

test("numeric filenames precede text and repeated filename keys keep the first direction", () => {
  const invocation = parseArguments(["-fileOrder", "FileName", "-fileOrder", "-FileName", "image10.png", "10", "image2.png", "2", "2.0"], exiftoolLimits);
  sortFiles(invocation, new Resources({ signal }));
  assert.deepEqual(invocation.files, ["2", "2.0", "10", "image2.png", "image10.png"]);
});
