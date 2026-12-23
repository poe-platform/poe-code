import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { filterExtensions } from "./extension-filter.js";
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

// Recorded contract: ExifTool 13.59 -ext/-extension, --ext inverse,
// leading dot, case-insensitive matching, repeated filters and wildcard.
test("extension filters select explicit files before either execution path reads them", async () => {
  const png = fixture("Hello");
  const jpeg = Uint8Array.from(Buffer.from("ffd8ffe1002245786966000049492a0008000000010012010300010000000600000000000000ffd9", "hex"));
  const files = ["a.PNG", "b.jpg", "plain", "trailing."];
  for (const [flags, selected] of [
    [[], files],
    [["-ext", "png"], ["a.PNG"]],
    [["-EXTENSION", ".PnG"], ["a.PNG"]],
    [["--ext", "png"], ["b.jpg", "plain", "trailing."]],
    [["--extension", ".JPG"], ["a.PNG", "plain", "trailing."]],
    [["-ext", "jpg", "-ext", "png"], ["a.PNG", "b.jpg"]],
    [["-ext", "*", "--ext", "."], ["a.PNG", "b.jpg"]],
    [["-ext", "."], ["plain", "trailing."]],
    [["--ext", "*", "-ext", "png"], ["a.PNG"]],
    [["-ext", "png", "--ext", "png", "-ext", "jpg"], ["b.jpg"]],
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    for (const file of selected) await writeFuseFile(fs, "/" + file, file === "b.jpg" ? jpeg : png);
    const args = [...flags, "-s3", "-FileName", ...files];
    const expected = selected.length === 1 ? selected[0] + "\n"
      : selected.map(file => "======== " + file + "\n" + file + "\n").join("") + String(selected.length).padStart(5) + " image files read\n";
    assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: expected, stderr: "" });
    const reads: string[] = [];
    assert.equal(evalSyncExiftool(undefined, args, file => { reads.push(file); assert.ok(selected.some(selectedFile => selectedFile === file)); return file === "b.jpg" ? jpeg : png; }), expected);
    assert.deepEqual(reads, selected);
  }
});

test("skipped operands are never acquired or written, including all-skipped invocations", async () => {
  const fs = createMemoryFuseFileSystem(), png = fixture("Hello");
  await writeFuseFile(fs, "/a.png", png);
  await writeFuseFile(fs, "/b.jpg", png);
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => { assert.notEqual(args[1], "b.jpg"); return lookup(...args); };
  const args = ["-ext", "png", "-Title=Changed", "-overwrite_original", "a.png", "b.jpg"];
  assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: "    1 image files updated\n", stderr: "" });
  const writes: string[] = [];
  assert.equal(evalSyncExiftool(undefined, args, file => { assert.equal(file, "a.png"); return png; }, file => { writes.push(file); return true; }), "    1 image files updated\n");
  assert.deepEqual(writes, ["a.png"]);
  fs.lookup = lookup;
  assert.deepEqual(await readFuseFile(fs, "/b.jpg"), png);
  fs.lookup = async () => { assert.fail("all-skipped invocation must not access files"); };
  assert.deepEqual(await invoke(["-ext", "gif", "a.png", "b.jpg"], fs), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(evalSyncExiftool(undefined, ["-ext", "gif", "a.png"], () => { assert.fail("skipped sync read"); }), "");
});

test("SDK filters share CLI semantics and do not let option values become flags", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", fixture());
  const args = createExiftoolArguments({ files: ["a.png", "b.jpg"], extensions: ["*"], excludedExtensions: ["jpg"], tags: ["FileName"], style: "values" }, { signal }).args;
  assert.deepEqual(await invoke(args, fs), { exitCode: 0, stdout: "a.png\n", stderr: "" });
  const literal = createExiftoolArguments({ files: ["a.png"], extensions: ["-Title=Changed"] }, { signal }).args;
  assert.equal(parseArguments(literal, exiftoolLimits).assignments.length, 0);
  assert.throws(() => createExiftoolArguments({ files: ["a.png"], extensions: ["png"] }, { signal, maxArguments: 3 }), /count exceeded/);
});

test("filtering preserves cumulative limits, argument/file admission and cancellation", async () => {
  const fs = createMemoryFuseFileSystem(), png = fixture();
  await writeFuseFile(fs, "/a.png", png);
  const args = ["-ext", "png", "-s3", "-FileName", "a.png", "missing.jpg"];
  assert.deepEqual(await invoke(args, fs, { limits: { maxInputBytes: png.length } }), { exitCode: 0, stdout: "a.png\n", stderr: "" });
  for (const limits of [{ maxInputBytes: png.length - 1 }, { maxDecodedBytes: 1 }, { maxWork: 1 }, { maxRetainedBytes: 1 }]) await assert.rejects(invoke(args, fs, { limits }), /budget exceeded/);
  await assert.rejects(invoke(args, fs, { limits: { maxOutputBytes: 1 } }), /output bytes exceeded/);
  for (const limits of [{ maxFiles: 1 }, { maxArguments: 5 }]) {
    const result = await invoke(args, fs, { limits });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /count exceeded/);
  }
  const reason = new Error("cancel extension filtering");
  await assert.rejects(invoke(args, fs, undefined, AbortSignal.abort(reason)), error => error === reason);
  const usage = new Resources({ signal });
  filterExtensions(parseArguments(args, exiftoolLimits), usage);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"]] as const) {
    const bounded = new Resources({ signal, [limit]: usage.usage[kind] });
    bounded.admit(kind, 1);
    assert.throws(() => filterExtensions(parseArguments(args, exiftoolLimits), bounded), /budget exceeded/);
  }
  const controller = new AbortController();
  const cancelled = new Resources({ signal: controller.signal });
  controller.abort(reason);
  assert.throws(() => filterExtensions(parseArguments(args, exiftoolLimits), cancelled), error => error === reason);
  const missingValue = await invoke(["a.png", "-ext"], fs);
  assert.equal(missingValue.exitCode, 1);
  assert.match(missingValue.stderr, /Missing argument for -ext/);
});
