import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture } from "../tests/fixtures.js";
import { pngChunk } from "./png.js";

const signal = new AbortController().signal;
async function check(bytes: Uint8Array, file: string, args: readonly string[], expected: string) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/" + file, bytes);
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand().execute({ command: "exiftool", args: [...args, file], fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  assert.equal(evalSyncExiftool(undefined, [...args, file], () => bytes), expected);
  assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
}

// ExifTool 13.59: EXIF rational values retain 15 significant digits. The
// reported 1234567/1000000 must not be rounded to 1.23 during decoding.
test("JPEG rational reads retain precision and integer neighbors", async () => {
  const tiff = new Uint8Array(54), view = new DataView(tiff.buffer);
  tiff.set([73, 73, 42, 0, 8, 0, 0, 0, 2, 0]);
  for (const [index, tag, numerator, denominator] of [[0, 0x11a, 1234567, 1000000], [1, 0x11b, 72, 1]] as const) {
    const offset = 10 + index * 12, data = 38 + index * 8;
    view.setUint16(offset, tag, true); view.setUint16(offset + 2, 5, true);
    view.setUint32(offset + 4, 1, true); view.setUint32(offset + 8, data, true);
    view.setUint32(data, numerator, true); view.setUint32(data + 4, denominator, true);
  }
  const bytes = new Uint8Array([255, 216, 255, 225, 0, tiff.length + 8, 69, 120, 105, 102, 0, 0, ...tiff, 255, 217]);
  for (const args of [["-XResolution", "-YResolution"], ["-n", "-XResolution", "-YResolution"], ["-XResolution#", "-YResolution"]]) {
    await check(bytes, "image.jpg", ["-s3", ...args], "1.234567\n72\n");
  }
});

// PNG.pm's IHDR ColorType PrintConv; -n and # expose the stored integer.
for (const [code, label] of [[0, "Grayscale"], [2, "RGB"], [3, "Palette"], [4, "Grayscale with Alpha"], [6, "RGB with Alpha"]] as const) {
  test(`PNG ColorType ${code} preserves raw and formatted values`, async () => {
    const bytes = fixture(), header = bytes.slice(16, 29);
    header[9] = code;
    bytes.set(pngChunk("IHDR", header), 8);
    for (const [args, value] of [[[], label], [["-n"], code], [["-ColorType#"], code]] as const) {
      await check(bytes, "image.png", ["-j", ...(args[0] === "-ColorType#" ? ["-ColorType#"] : ["-ColorType"]), "-ImageWidth", ...(args[0] === "-ColorType#" ? [] : args)],
        '[{\n  "SourceFile": "image.png",\n  "ColorType": ' + JSON.stringify(value) + ',\n  "ImageWidth": 1\n}]\n');
    }
  });
}

// ExifTool.pm MakeDescription separates words and acronyms. -s retains names.
test("default text describes tags while explicit short formats retain identifiers", async () => {
  const bytes = fixture("Hello");
  const tags = ["ImageWidth", "MIMEType", "ColorType", "Title"];
  for (const [flags, names, group] of [
    [[], ["Image Width", "MIME Type", "Color Type", "Title"], ""],
    [["-G1"], ["Image Width", "MIME Type", "Color Type", "Title"], "[PNG]           "],
    [["-s"], tags, ""],
    [["-s1"], tags, ""],
  ] as const) {
    await check(bytes, "image.png", [...flags, ...tags.map(name => "-" + name)],
      names.map((name, index) => group + name.padEnd(32) + ": " + ["1", "image/png", "Grayscale with Alpha", "Hello"][index] + "\n").join(""));
  }
  await check(bytes, "image.png", ["-f", "-MissingTag"], "Missing Tag                     : -\n");
  await check(bytes, "image.png", ["-f", "-Model"], "Model                           : -\n");
  await check(bytes, "image.png", ["-s2", "-ImageWidth"], "ImageWidth: 1\n");
  await check(bytes, "image.png", ["-s3", "-ImageWidth"], "1\n");
  for (const style of [undefined, "short"] as const) {
    const { args } = createExiftoolArguments({ files: ["image.png"], tags: ["ImageWidth"], ...(style ? { style } : {}) }, { signal });
    await check(bytes, "image.png", args.slice(0, -1), (style ? "ImageWidth" : "Image Width").padEnd(32) + ": 1\n");
  }
});
