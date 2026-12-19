import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
function jpeg(marker: number, width = 17, height = 9, sampling = 0x22): Uint8Array {
  const components = sampling === 0 ? [1, 0x11, 0] : [1, sampling, 0, 2, 0x11, 1, 3, 0x11, 1];
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 2, 1, 0, 72, 0, 96, 0, 0,
    0xff, marker, 0, 8 + components.length, 8, 0, height, 0, width, components.length / 3, ...components,
    0xff, 0xd9,
  ]);
}

// Recorded from ExifTool.pm JPEG::SOF PrintConv (2200871d9cef).
test("JPEG EncodingProcess selects the actual SOF marker in display, numeric and JSON output", () => {
  for (const [marker, display] of [
    [0xc0, "Baseline DCT, Huffman coding"],
    [0xc2, "Progressive DCT, Huffman coding"],
  ] as const) {
    for (const [width, height] of [[1, 1], [17, 9]] as const) for (const sampling of [0, 0x11, 0x22]) {
      const input = jpeg(marker, width, height, sampling);
      for (const numeric of [false, true]) {
        const expected = numeric ? marker - 0xc0 : display;
        assert.equal(evalSyncExiftool(input, ["-s3", ...(numeric ? ["-n"] : []), "-EncodingProcess", "-"]), expected + "\n");
        const carrier = createExiftoolArguments({ files: ["-"], numeric, format: "json",
          tags: ["EncodingProcess", "ImageWidth", "ImageHeight", "BitsPerSample", "ResolutionUnit", "XResolution", "YResolution"],
        }, { signal });
        assert.deepEqual(JSON.parse(evalSyncExiftool(input, carrier.args)!), [{
          SourceFile: "-", EncodingProcess: expected, ImageWidth: width, ImageHeight: height,
          BitsPerSample: 8, ResolutionUnit: numeric ? 1 : "inches", XResolution: 72, YResolution: 96,
        }]);
      }
      assert.equal(evalSyncExiftool(input, ["-s3", "-EncodingProcess#", "-"]), marker - 0xc0 + "\n");
    }
  }
});

test("JPEG EncodingProcess command succeeds without modifying the input", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = jpeg(0xc2);
    await writeFuseFile(fs, "/a.jpg", input);
    for (const numeric of [false, true]) {
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool",
        args: ["-s3", ...(numeric ? ["-n"] : []), "-EncodingProcess", "/a.jpg"],
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: 0, stdout: numeric ? "2\n" : "Progressive DCT, Huffman coding\n", stderr: "",
      });
    }
    assert.deepEqual(await readFuseFile(fs, "/a.jpg"), input);
  } finally { await fs.destroy(); }
});

test("JPEG EncodingProcess covers the other admitted frame processes", () => {
  for (const [marker, display] of [
    [0xc1, "Extended sequential DCT, Huffman coding"], [0xc3, "Lossless, Huffman coding"],
    [0xc5, "Sequential DCT, differential Huffman coding"], [0xc6, "Progressive DCT, differential Huffman coding"],
    [0xc7, "Lossless, Differential Huffman coding"], [0xc9, "Extended sequential DCT, arithmetic coding"],
    [0xca, "Progressive DCT, arithmetic coding"], [0xcb, "Lossless, arithmetic coding"],
    [0xcd, "Sequential DCT, differential arithmetic coding"], [0xce, "Progressive DCT, differential arithmetic coding"],
    [0xcf, "Lossless, differential arithmetic coding"],
  ] as const) {
    assert.equal(evalSyncExiftool(jpeg(marker), ["-s3", "-EncodingProcess", "-"]), display + "\n");
    assert.equal(evalSyncExiftool(jpeg(marker), ["-s3", "-n", "-EncodingProcess", "-"]), marker - 0xc0 + "\n");
  }
});

test("JPEG EncodingProcess stays read only and preserves segment bounds and resource limits", () => {
  const input = jpeg(0xc0);
  assert.equal(evalSyncExiftool(new Uint8Array([255, 216, 255, 217]), ["-s3", "-EncodingProcess", "-"]), "");
  assert.throws(() => editJpeg(input, [{ name: "EncodingProcess", operation: "set", value: "2" }], { signal }), /Tag write not yet supported/);
  const truncated = input.slice(); truncated[22] = 255;
  assert.throws(() => inspectJpeg(truncated, { signal }), /Truncated JPEG segment/);
  assert.throws(() => inspectJpeg(new Uint8Array([255, 216, 255, 192, 0, 7, 8, 0, 1, 0, 1, 255, 217]), { signal }), /Truncated JPEG frame/);
  const resources = new Resources({ signal });
  inspectJpeg(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  const reason = new Error("cancel JPEG read");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
