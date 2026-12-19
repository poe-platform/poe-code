import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
function jpeg(sampling: readonly number[], marker = 0xc0, width = 17, height = 9): Uint8Array {
  const components = sampling.flatMap((value, index) => [index + 1, value, 0]);
  return new Uint8Array([
    255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 2, 1, 0, 72, 0, 96, 0, 0,
    255, marker, 0, 8 + components.length, 8, 0, height, 0, width, sampling.length, ...components,
    255, 217,
  ]);
}

// ExifTool 13.59 (2200871d9cef), JPEG SOF sampling ratios and PrintConv table.
test("JPEG sampling selects display and numeric values with unchanged dimension and density controls", () => {
  for (const [sampling, value, display] of [
    [[0x22, 0x11, 0x11], "2 2", "YCbCr4:2:0 (2 2)"],
    [[0x11, 0x11, 0x11], "1 1", "YCbCr4:4:4 (1 1)"],
  ] as const) for (const marker of [0xc0, 0xc2]) for (const [width, height] of [[1, 1], [17, 9]] as const) {
    const input = jpeg(sampling, marker, width, height);
    for (const numeric of [false, true]) {
      const expected = numeric ? value : display;
      assert.equal(evalSyncExiftool(input, ["-s3", ...(numeric ? ["-n"] : []), "-YCbCrSubSampling", "-"]), expected + "\n");
      const carrier = createExiftoolArguments({ files: ["-"], numeric, format: "json",
        tags: ["YCbCrSubSampling", "ImageWidth", "ImageHeight", "BitsPerSample", "ResolutionUnit", "XResolution", "YResolution"],
      }, { signal });
      assert.deepEqual(JSON.parse(evalSyncExiftool(input, carrier.args)!), [{
        SourceFile: "-", YCbCrSubSampling: expected, ImageWidth: width, ImageHeight: height,
        BitsPerSample: 8, ResolutionUnit: numeric ? 1 : "inches", XResolution: 72, YResolution: 96,
      }]);
    }
    assert.equal(evalSyncExiftool(input, ["-s3", "-YCbCrSubSampling#", "-"]), value + "\n");
  }
});

test("JPEG sampling command exits successfully without modifying the image", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = jpeg([0x22, 0x11, 0x11]);
    await writeFuseFile(fs, "/a.jpg", input);
    for (const numeric of [false, true]) {
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool",
        args: ["-s3", ...(numeric ? ["-n"] : []), "-YCbCrSubSampling", "/a.jpg"],
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: 0, stdout: numeric ? "2 2\n" : "YCbCr4:2:0 (2 2)\n", stderr: "",
      });
    }
    assert.deepEqual(await readFuseFile(fs, "/a.jpg"), input);
  } finally { await fs.destroy(); }
});

test("JPEG sampling uses min/max across all three components on each axis", () => {
  for (const [sampling, display] of [
    [[0x11, 0x21, 0x11], "YCbCr4:2:2 (2 1)"],
    [[0x22, 0x44, 0x22], "YCbCr4:2:0 (2 2)"],
    [[0x11, 0x11, 0x41], "YCbCr4:1:1 (4 1)"],
    [[0x41, 0x12, 0x11], "YCbCr4:1:0 (4 2)"],
    [[0x11, 0x12, 0x11], "YCbCr4:4:0 (1 2)"],
    [[0x11, 0x11, 0x14], "YCbCr4:4:1 (1 4)"],
    [[0x21, 0x14, 0x11], "YCbCr4:2:1 (2 4)"],
    [[0x31, 0x11, 0x11], "Unknown (3 1)"],
  ] as const) assert.equal(evalSyncExiftool(jpeg(sampling), ["-s3", "-YCbCrSubSampling", "-"]), display + "\n");
});

test("JPEG sampling is absent for grayscale, incomplete components and zero sampling factors", () => {
  const incomplete = jpeg([0x22, 0x11]); incomplete[29] = 3;
  for (const input of [jpeg([0x11]), jpeg([0x11, 0x11, 0x11, 0x11]), incomplete,
    jpeg([0x22, 0x01, 0x11]), jpeg([0x22, 0x11, 0x10])]) {
    assert.equal(evalSyncExiftool(input, ["-s3", "-YCbCrSubSampling", "-"]), "");
    assert.deepEqual(JSON.parse(evalSyncExiftool(input, ["-j", "-n", "-YCbCrSubSampling", "-"])!), [{ SourceFile: "-" }]);
  }
});

test("JPEG sampling remains read only and preserves bounds, budgets and cancellation", () => {
  const input = jpeg([0x22, 0x11, 0x11]);
  assert.throws(() => editJpeg(input, [{ name: "YCbCrSubSampling", operation: "set", value: "1 1" }], { signal }), /Tag write not yet supported/);
  const truncated = input.slice(); truncated[22] = 255;
  assert.throws(() => inspectJpeg(truncated, { signal }), /Truncated JPEG segment/);
  const resources = new Resources({ signal });
  inspectJpeg(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  const reason = new Error("cancel sampling read");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
