import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { jpegFrameScan } from "../tests/fixtures.js";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
const adobe = [65, 100, 111, 98, 101, 0, 100, 0, 0, 0, 0];
function jpeg(payload: readonly number[], marker = 238): Uint8Array {
  return new Uint8Array([255, 216, 255, marker, 0, payload.length + 2, ...payload, ...jpegFrameScan]);
}

// ExifTool JPEG.pm Adobe PrintConv: 0 Unknown (RGB or CMYK), 1 YCbCr, 2 YCCK.
test("Adobe ColorTransform reads exact display and numeric values through CLI and SDK", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [value, label] of [[0, "Unknown (RGB or CMYK)"], [1, "YCbCr"], [2, "YCCK"]] as const) {
      const input = jpeg([...adobe, value]);
      await writeFuseFile(fs, "/a.jpg", input);
      for (const numeric of [false, true]) {
        const expected = numeric ? value : label;
        const args = ["-s3", ...(numeric ? ["-n"] : []), "-ColorTransform", "a.jpg"];
        let stdout = "", stderr = "";
        const result = await createExiftoolCommand().execute({ command: "exiftool", args,
          fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected + "\n", stderr: "" });
        assert.equal(evalSyncExiftool(undefined, args, () => input), expected + "\n");
        const carrier = createExiftoolArguments({ files: ["a.jpg"], numeric, format: "json",
          tags: ["ColorTransform", "ImageWidth", "ImageHeight", "BitsPerSample"],
        }, { signal });
        assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => input)!), [{
          SourceFile: "a.jpg", ColorTransform: expected, ImageWidth: 64, ImageHeight: 32, BitsPerSample: 8,
        }]);
      }
      assert.equal(evalSyncExiftool(input, ["-s3", "-Adobe:ColorTransform#", "-"]), `${value}\n`);
      assert.deepEqual(await readFuseFile(fs, "/a.jpg"), input);
    }
  } finally { await fs.destroy(); }
});

test("ColorTransform requires a complete Adobe APP14 header and remains read only", () => {
  for (const input of [new Uint8Array([255, 216, ...jpegFrameScan]), jpeg(adobe),
    jpeg(adobe.slice(0, 4)), jpeg([88, ...adobe.slice(1), 1]), jpeg([...adobe, 1], 237)]) {
    assert.equal(evalSyncExiftool(input, ["-s3", "-ColorTransform", "-"]), "");
    assert.deepEqual(JSON.parse(evalSyncExiftool(input, ["-j", "-ColorTransform", "-"])!), [{ SourceFile: "-" }]);
  }
  assert.equal(evalSyncExiftool(jpeg([...adobe, 2, 99]), ["-s3", "-ColorTransform", "-"]), "YCCK\n");
  assert.equal(evalSyncExiftool(jpeg([...adobe, 255]), ["-s3", "-n", "-ColorTransform", "-"]), "255\n");
  assert.throws(() => editJpeg(jpeg([...adobe, 1]), [{ name: "ColorTransform", operation: "set", value: "2" }], { signal }), /Tag write not yet supported/);
});

test("ColorTransform retains JPEG segment bounds, resource budgets and cancellation", () => {
  const input = jpeg([...adobe, 2]);
  const truncated = input.slice(); truncated[4] = 255;
  assert.throws(() => inspectJpeg(truncated, { signal }), /Truncated JPEG segment/);
  const resources = new Resources({ signal });
  const tag = inspectJpeg(input, resources).tags.find(tag => tag.name === "ColorTransform");
  assert.equal(tag?.value, "2");
  assert.equal(tag?.printValue, "YCCK");
  assert.equal(tag?.group, "Adobe");
  assert.equal(tag?.offset, 17);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  assert.throws(() => inspectJpeg(input, { signal, maxInputBytes: input.length - 1 }), /budget exceeded/);
  const reason = new Error("cancel Adobe header");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
