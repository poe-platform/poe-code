import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { parseArguments } from "./arguments.js";
import { encodeJsonTagValue } from "./presentation.js";
import { Resources, exiftoolLimits } from "./resources.js";
import { inspectTiff } from "./tiff.js";
import { createExiftoolArguments } from "./sdk.js";

// ExifTool 13.59 (2200871d9cef988051d2a99d67df3bda6cbb30a8):
// -D/-H wrap JSON values in id/val and prefix text with the stored tag ID.
const jpeg = new Uint8Array(Buffer.from("ffd8ffe1002245786966000049492a0008000000010012010300010000000600000000000000ffd9", "hex"));
async function invoke(flags: readonly string[], options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.jpg", jpeg);
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args: [...flags, "a.jpg"], fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual(await readFuseFile(fs, "/a.jpg"), jpeg);
  return { ...result, stdout, stderr };
}

for (const [flag, id] of [["-D", 274], ["-decimal", 274], ["-H", "0x0112"], ["-hex", "0x0112"]] as const) {
  test(`${flag} includes the EXIF ID without changing print conversion`, async () => {
    const args = ["-j", flag, "-Orientation"];
    const result = await invoke(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "a.jpg", Orientation: { id, val: "Rotate 90 CW" } }]);
    assert.equal(evalSyncExiftool(undefined, [...args, "a.jpg"], () => jpeg), result.stdout);
  });
}

test("tag IDs preserve plain JSON, numeric values, option ordering and SDK parity", async () => {
  const plain = await invoke(["-j", "-Orientation"]);
  assert.deepEqual(JSON.parse(plain.stdout), [{ SourceFile: "a.jpg", Orientation: "Rotate 90 CW" }]);
  const numeric = await invoke(["-j", "-H", "-D", "-Orientation#"]);
  assert.deepEqual(JSON.parse(numeric.stdout), [{ SourceFile: "a.jpg", Orientation: { id: 274, val: 6 } }]);
  for (const tagIds of ["decimal", "hex"] as const) {
    const { args } = createExiftoolArguments({ files: ["a.jpg"], tags: ["Orientation"], format: "json", tagIds }, { signal: new AbortController().signal });
    assert.equal(evalSyncExiftool(undefined, args, () => jpeg), (await invoke(["-j", tagIds === "decimal" ? "-D" : "-H", "-Orientation"])).stdout);
  }
});

test("text IDs honor widths and short styles in both entry points", async () => {
  for (const [flags, expected] of [
    [["-D"], "  274 Orientation                     : Rotate 90 CW\n"],
    [["-H"], "0x0112 Orientation                     : Rotate 90 CW\n"],
    [["-D", "-s"], "  274 Orientation                     : Rotate 90 CW\n"],
    [["-H", "-s2"], "0x0112 Orientation: Rotate 90 CW\n"],
    [["-D", "-s3"], "274 Rotate 90 CW\n"],
    [["-H", "-G1"], "[IFD0]          0x0112 Orientation                     : Rotate 90 CW\n"],
  ] as const) {
    const args = [...flags, "-Orientation"];
    assert.deepEqual(await invoke(args), { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncExiftool(undefined, [...args, "a.jpg"], () => jpeg), expected);
  }
});

test("ID extraction respects finite quotas and propagates cancellation", async () => {
  const args = ["-j", "-H", "-Orientation"];
  for (const limits of [{ maxWork: 1 }, { maxDecodedBytes: 80 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 32 }]) {
    await assert.rejects(invoke(args, { limits }), /budget|bytes exceeded/);
  }
  const controller = new AbortController();
  const reason = new Error("stop ID extraction");
  controller.abort(reason);
  await assert.rejects(invoke(args, undefined, controller.signal), error => error === reason);
});

test("TIFF IDs and escaped JSON are charged before serialization", () => {
  const signal = new AbortController().signal;
  const tiff = jpeg.slice(12, -2);
  const view = new DataView(tiff.buffer);
  view.setUint16(10, 0x010e, true); // ImageDescription
  view.setUint16(12, 2, true);
  view.setUint32(14, 4, true);
  tiff.set([65, 34, 10, 0], 18);
  const tag = inspectTiff(tiff, { signal }).tags.find(tag => tag.name === "ImageDescription")!;
  const invocation = parseArguments(["-j", "-H", "a.tiff"], exiftoolLimits);
  const resources = new Resources({ signal });
  const encoded = encodeJsonTagValue(tag, invocation, resources);
  assert.deepEqual(JSON.parse(encoded), { id: "0x010e", val: 'A"\n' });
  assert.ok(resources.usage.output >= Buffer.byteLength(encoded));
  for (const [kind, limit] of [["work", "maxWork"], ["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["output", "maxOutputBytes"]] as const) {
    assert.throws(() => encodeJsonTagValue(tag, invocation, new Resources({ signal, [limit]: resources.usage[kind] - 1 })), /budget exceeded/);
  }
  const reason = new Error("stop serialization");
  const controller = new AbortController();
  const aborted = new Resources({ signal: controller.signal });
  controller.abort(reason);
  assert.throws(() => encodeJsonTagValue(tag, invocation, aborted), error => error === reason);
});
