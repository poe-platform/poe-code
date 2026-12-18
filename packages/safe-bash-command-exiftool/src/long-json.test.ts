import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { encodeJsonTagValue } from "./presentation.js";
import { inspectJpeg } from "./jpeg.js";
import { parseArguments } from "./arguments.js";
import { Resources, exiftoolLimits } from "./resources.js";

// ExifTool 13.59 -long: Orientation has PrintConv, FileType does not.
const jpeg = Buffer.from("ffd8ffe1002245786966000049492a0008000000010012010300010000000600000000000000ffd9", "hex");
async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.jpg", jpeg);
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a.jpg")), jpeg);
  return { ...result, stdout, stderr };
}

test("JSON long adds descriptions and only differing unconverted values", async () => {
  for (const flag of ["-l", "-long", "-LONG"]) {
    const args = ["-j", flag, "-Orientation", "-FileType", "a.jpg"];
    const result = await invoke(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "a.jpg", Orientation: { desc: "Orientation", val: "Rotate 90 CW", num: 6 }, FileType: { desc: "File Type", val: "JPEG" } }]);
    assert.equal(evalSyncExiftool(undefined, args, () => jpeg), result.stdout);
  }
});

test("ordinary JSON retains scalar values and numeric long JSON omits num", async () => {
  const control = await invoke(["-j", "-Orientation", "a.jpg"]);
  assert.equal(control.exitCode, 0, control.stderr);
  assert.deepEqual(JSON.parse(control.stdout), [{ SourceFile: "a.jpg", Orientation: "Rotate 90 CW" }]);
  for (const flags of [["-n", "-Orientation"], ["-Orientation#"]]) {
    const result = await invoke(["-j", "-l", ...flags, "a.jpg"]);
    assert.equal(result.exitCode, 0, result.stderr);
    const [record] = JSON.parse(result.stdout);
    assert.deepEqual(Object.values(record).slice(1), [{ desc: "Orientation", val: 6 }]);
  }
});

test("long JSON retains finite limits and original cancellation reasons", async () => {
  const args = ["-j", "-l", "-Orientation", "a.jpg"];
  for (const limits of [{ maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(args, { limits }), /(?:budget|bytes) exceeded/);
  }
  const reason = new Error("cancel long JSON");
  await assert.rejects(invoke(args, undefined, AbortSignal.abort(reason)), error => error === reason);
});

test("SDK long JSON agrees with CLI", async () => {
  const { args } = createExiftoolArguments({ files: ["a.jpg"], tags: ["Orientation"], format: "json", long: true }, { signal: new AbortController().signal });
  assert.deepEqual(await invoke(args), await invoke(["-j", "-l", "-Orientation", "a.jpg"]));
});

test("long JSON composes with IDs and quoted scalars", async () => {
  const result = await invoke(["-j", "-l", "-D", "-api", "StructFormat=JSONQ", "-Orientation", "a.jpg"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "a.jpg", Orientation: { id: "274", desc: "Orientation", val: "Rotate 90 CW", num: "6" } }]);
});

test("long JSON reserves expanded strings and keeps lists as arrays", () => {
  const signal = new AbortController().signal;
  const tag = inspectJpeg(jpeg, { signal }).tags.find(tag => tag.name === "Orientation")!;
  const invocation = parseArguments(["-j", "-l", "a.jpg"], exiftoolLimits);
  const value = '\x01\x01\x01\x01\x01\x01\x01\x01';
  const text = { ...tag, name: "Title", value, listValues: [value, '"quoted"'] };
  const output = encodeJsonTagValue(text, invocation, new Resources({ signal }));
  assert.deepEqual(JSON.parse(output), { desc: "Title", val: [value, '"quoted"'] });
  for (const limit of ["maxWork", "maxDecodedBytes", "maxRetainedBytes", "maxOutputBytes"] as const) {
    assert.throws(() => encodeJsonTagValue(text, invocation, new Resources({ signal, [limit]: 60 })), /budget exceeded/);
  }
  const controller = new AbortController(), reason = new Error("cancel encoding");
  const resources = new Resources({ signal: controller.signal });
  controller.abort(reason);
  assert.throws(() => encodeJsonTagValue(text, invocation, resources), error => error === reason);
});
