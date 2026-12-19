import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
function jpeg(count: number, marker = 0xc0, width = 17, height = 9, sampling = 0x22): Uint8Array {
  const components = Array.from({ length: count }, (_, index) => [index + 1, index === 0 ? sampling : 0x11, 0]).flat();
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 2, 1, 0, 72, 0, 96, 0, 0,
    0xff, marker, 0, 8 + components.length, 8, 0, height, 0, width, count, ...components,
    0xff, 0xd9,
  ]);
}

// ExifTool 13.59 ExifTool.pm: ColorComponents is the unsigned SOF byte after width.
test("JPEG ColorComponents reads grayscale and color frames in text and JSON with unchanged controls", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const count of [1, 3, 4]) for (const marker of [0xc0, 0xc2]) {
      for (const [width, height] of [[1, 1], [17, 9]] as const) for (const sampling of [0x11, 0x22]) {
        const input = jpeg(count, marker, width, height, sampling);
        await writeFuseFile(fs, "/a.jpg", input);
        for (const numeric of [false, true]) {
          const args = ["-s3", ...(numeric ? ["-n"] : []), "-ColorComponents", "/a.jpg"];
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool", args,
            fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: count + "\n", stderr: "" });
          const carrier = createExiftoolArguments({ files: ["/a.jpg"], numeric, format: "json",
            tags: ["ColorComponents", "ImageWidth", "ImageHeight", "BitsPerSample", "ResolutionUnit", "XResolution", "YResolution"],
          }, { signal });
          assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, carrier.args, () => input)!), [{
            SourceFile: "/a.jpg", ColorComponents: count, ImageWidth: width, ImageHeight: height,
            BitsPerSample: 8, ResolutionUnit: numeric ? 1 : "inches", XResolution: 72, YResolution: 96,
          }]);
        }
        assert.deepEqual(await readFuseFile(fs, "/a.jpg"), input);
      }
    }
  } finally { await fs.destroy(); }
});

test("JPEG ColorComponents supports grouped selection and stays read only", () => {
  const input = jpeg(1);
  assert.equal(evalSyncExiftool(input, ["-s3", "-JPEG:ColorComponents#", "-"]), "1\n");
  assert.deepEqual(JSON.parse(evalSyncExiftool(new Uint8Array([255, 216, 255, 217]), ["-j", "-ColorComponents", "-"])!), [{ SourceFile: "-" }]);
  assert.throws(() => editJpeg(input, [{ name: "ColorComponents", operation: "set", value: "3" }], { signal }), /Tag write not yet supported/);
});

test("JPEG ColorComponents preserves frame bounds, budgets and cancellation", () => {
  const input = jpeg(3);
  const truncated = new Uint8Array([255, 216, 255, 192, 0, 7, 8, 0, 9, 0, 17, 255, 217]);
  assert.throws(() => inspectJpeg(truncated, { signal }), /Truncated JPEG frame/);
  const badLength = input.slice(); badLength[4] = 255;
  assert.throws(() => inspectJpeg(badLength, { signal }), /Truncated JPEG segment/);
  const resources = new Resources({ signal });
  const tag = inspectJpeg(input, resources).tags.find(tag => tag.name === "ColorComponents");
  assert.equal(tag?.value, "3");
  assert.equal(tag?.group, "JPEG");
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  const reason = new Error("cancel JPEG");
  assert.throws(() => inspectJpeg(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
