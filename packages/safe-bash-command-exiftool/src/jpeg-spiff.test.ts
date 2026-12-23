import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import recording from "./fixtures/jpeg-spiff.json" with { type: "json" };
import colorRecording from "./fixtures/jpeg-spiff-color.json" with { type: "json" };

const signal = new AbortController().signal;
async function run(args: readonly string[], files = recording.files, limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", acquired = 0;
  try {
    for (const [name, hex] of Object.entries(files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
    const read = fs.read.bind(fs);
    fs.read = async (...args) => {
      const bytes = await read(...args);
      acquired += bytes.length;
      return bytes;
    };
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { result: { ...result, stdout, stderr }, acquired };
  } finally {
    for (const [name, hex] of Object.entries(files)) assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(Buffer.from(hex, "hex")));
    await fs.destroy();
  }
}

for (const fixture of [recording, colorRecording]) for (const row of fixture.cases) test("SPIFF matches recorded " + row.name, async () => {
  assert.deepEqual((await run(row.args, fixture.files)).result, { exitCode: row.exitCode, stdout: row.stdout, stderr: row.stderr });
});

function jpeg(): Uint8Array {
  // ExifTool 13.59 JPEG.pm SPIFF 1.2: two extra bytes before the uint32 dimensions.
  return new Uint8Array([
    255, 216, 255, 232, 0, 34,
    83, 80, 73, 70, 70, 0, 1, 2, 1, 4, 0, 0,
    0x80, 0, 0, 1, 1, 2, 3, 4, 12, 16, 5, 1, 0, 0, 0, 72, 0, 0, 0, 144,
    255, 192, 0, 17, 8, 0, 9, 0, 17, 3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0,
    255, 217,
  ]);
}

test("SPIFF and frame values remain distinct in grouped SDK JSON and selection", () => {
  const input = jpeg();
  const tags = ["ImageWidth", "ImageHeight", "ColorComponents", "BitsPerSample"];
  for (const numeric of [false, true]) {
    const carrier = createExiftoolArguments({ files: ["-"], tags, format: "json", groupFamily: 1, duplicates: true, numeric }, { signal });
    assert.deepEqual(JSON.parse(evalSyncExiftool(input, carrier.args)!), [{ SourceFile: "-",
      "SPIFF:ImageWidth": 0x01020304, "File:ImageWidth": 17,
      "SPIFF:ImageHeight": 0x80000001, "File:ImageHeight": 9,
      "SPIFF:ColorComponents": 4, "File:ColorComponents": 3,
      "SPIFF:BitsPerSample": 16, "File:BitsPerSample": 8,
    }]);
  }
  assert.equal(evalSyncExiftool(input, ["-s3", "-SPIFF:ImageWidth", "-File:ImageWidth", "-"]), "16909060\n17\n");
  assert.equal(evalSyncExiftool(input, ["-s3", "-ImageWidth", "-"]), "17\n");
});

test("SPIFF checks segment bounds and does not decode other APP8 layouts", () => {
  const input = jpeg();
  for (const [offset, value] of [[3, 231], [6, 0], [11, 1], [12, 2], [13, 1]]) {
    const other = input.slice(); other[offset!] = value!;
    assert.equal(inspectJpeg(other, { signal }).tags.some(tag => tag.group === "SPIFF" && ["ImageWidth", "ImageHeight", "ColorComponents", "BitsPerSample"].includes(tag.name)), false);
  }
  const truncated = new Uint8Array([...input.subarray(0, 27), 255, 217]);
  truncated[5] = 23;
  assert.throws(() => inspectJpeg(truncated, { signal }), /Truncated SPIFF/);
});

test("SPIFF color space and compression keep their own labels and numeric SDK values", () => {
  const input = jpeg();
  for (const numeric of [false, true]) {
    const { args } = createExiftoolArguments({ files: ["-"], tags: ["SPIFF:ColorSpace", "SPIFF:Compression"], format: "json", groupFamily: 1, numeric }, { signal });
    assert.deepEqual(JSON.parse(evalSyncExiftool(input, args)!), [{ SourceFile: "-",
      "SPIFF:ColorSpace": numeric ? 12 : "CMYK", "SPIFF:Compression": numeric ? 5 : "JPEG",
    }]);
  }
  input[26] = 255; input[28] = 254;
  assert.equal(evalSyncExiftool(input, ["-s3", "-SPIFF:ColorSpace", "-SPIFF:Compression", "-"]), "Unknown (255)\nUnknown (254)\n");
  assert.equal(evalSyncExiftool(input, ["-s3", "-n", "-SPIFF:ColorSpace", "-SPIFF:Compression", "-"]), "255\n254\n");
});

test("SPIFF shares metadata and output budgets and cancellation", async () => {
  const input = jpeg(), resources = new Resources({ signal });
  inspectJpeg(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  const reason = new Error("cancel SPIFF");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
  const row = colorRecording.cases[0]!;
  assert.deepEqual((await run(row.args, colorRecording.files, { maxOutputBytes: Buffer.byteLength(row.stdout) })).result,
    { exitCode: 0, stdout: row.stdout, stderr: "" });
  await assert.rejects(run(row.args, colorRecording.files, { maxOutputBytes: Buffer.byteLength(row.stdout) - 1 }), /output budget/);
});

test("SPIFF metadata acquisition skips the JPEG pixel stream", async () => {
  const header = jpeg().subarray(0, -2), input = new Uint8Array(1024 * 1024);
  input.set(header);
  input.set([255, 218, 0, 2], header.length);
  input.set([255, 217], input.length - 2);
  const { result, acquired } = await run(["-s3", "-SPIFF:ColorComponents", "-SPIFF:ColorSpace", "-SPIFF:Compression", "input.jpg"],
    { "input.jpg": Buffer.from(input).toString("hex") }, { maxRetainedBytes: 100_000, maxWork: 100_000 });
  assert.deepEqual(result, { exitCode: 0, stdout: "4\nCMYK\nJPEG\n", stderr: "" });
  assert.ok(acquired < 1024, "metadata acquisition must skip image pixels");
});
