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
function jpeg(payload: readonly number[], marker = 224): Uint8Array {
  return new Uint8Array([255, 216, 255, marker, 0, payload.length + 2, ...payload, ...jpegFrameScan]);
}

// ExifTool 13.59 ExifTool.pm JFIF: two unsigned bytes; PrintConv "%d.%.2d".
test("JFIFVersion reads display and numeric values with unchanged JPEG dimensions and density", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [major, minor, unit, display] of [[1, 1, 0, "1.01"], [1, 2, 1, "1.02"], [2, 10, 2, "2.10"]] as const) {
      const input = jpeg([74, 70, 73, 70, 0, major, minor, unit, 0, 72, 0, 96, 0, 0]);
      await writeFuseFile(fs, "/a.jpg", input);
      for (const numeric of [false, true]) {
        const expected = numeric ? `${major} ${minor}` : display;
        const args = ["-s3", ...(numeric ? ["-n"] : []), "-JFIFVersion", "a.jpg"];
        let stdout = "", stderr = "";
        const result = await createExiftoolCommand().execute({ command: "exiftool", args,
          fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected + "\n", stderr: "" });
        assert.equal(evalSyncExiftool(undefined, args, () => input), expected + "\n");
        const carrier = createExiftoolArguments({ files: ["a.jpg"], numeric, format: "json",
          tags: ["JFIFVersion", "ImageWidth", "ImageHeight", "BitsPerSample", "ResolutionUnit", "XResolution", "YResolution"],
        }, { signal });
        assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => input)!), [{
          SourceFile: "a.jpg", JFIFVersion: numeric ? expected : Number(display),
          ImageWidth: 64, ImageHeight: 32, BitsPerSample: 8,
          ResolutionUnit: numeric ? unit : ["None", "inches", "cm"][unit], XResolution: 72, YResolution: 96,
        }]);
      }
      assert.equal(evalSyncExiftool(input, ["-s3", "-JFIF:JFIFVersion#", "-"]), `${major} ${minor}\n`);
      assert.deepEqual(await readFuseFile(fs, "/a.jpg"), input);
    }
  } finally { await fs.destroy(); }
});

test("JFIFVersion is absent without a complete JFIF APP0 and remains read only", () => {
  const payload = [74, 70, 73, 70, 0, 1, 2, 0, 0, 72, 0, 96, 0, 0];
  for (const input of [new Uint8Array([255, 216, ...jpegFrameScan]), jpeg(payload.slice(0, 6)),
    jpeg(payload.slice(0, 13)), jpeg([74, 70, 88, 88, ...payload.slice(4)]), jpeg(payload, 227)]) {
    assert.equal(evalSyncExiftool(input, ["-s3", "-JFIFVersion", "-"]), "");
    assert.deepEqual(JSON.parse(evalSyncExiftool(input, ["-j", "-JFIFVersion", "-"])!), [{ SourceFile: "-" }]);
  }
  assert.throws(() => editJpeg(jpeg(payload), [{ name: "JFIFVersion", operation: "set", value: "1.01" }], { signal }), /Tag write not yet supported/);
});

test("JFIFVersion preserves JPEG segment bounds, resource budgets and cancellation", () => {
  const input = jpeg([74, 70, 73, 70, 0, 1, 2, 0, 0, 72, 0, 96, 0, 0]);
  const truncated = input.slice(); truncated[4] = 255;
  assert.throws(() => inspectJpeg(truncated, { signal }), /Truncated JPEG segment/);
  const resources = new Resources({ signal });
  const tag = inspectJpeg(input, resources).tags.find(tag => tag.name === "JFIFVersion");
  assert.equal(tag?.value, "1 2");
  assert.equal(tag?.printValue, "1.02");
  assert.equal(tag?.group, "JFIF");
  assert.equal(tag?.offset, 11);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  const reason = new Error("cancel JFIF");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
