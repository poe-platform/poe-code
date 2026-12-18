import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./command.js";
import { inspectContainerOrWebp } from "./containers.js";
import { tagDescription } from "./presentation.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
// Metadata-only RIFF, VP8X canvas 2x3 and an ANIM chunk. ExifTool 13.59
// RIFF.pm VP8X uses int32u and DecodeBits: zero is '(none)', unknown bits '[n]'.
const input = new Uint8Array(Buffer.from("524946462400000057454250565038580a00000002000000010000020000414e494d06000000000000000300", "hex"));

for (const [flags, display] of [[2, "Animation"], [0, "(none)"], [62, "Animation, XMP, EXIF, Alpha, ICC Profile"], [0x80000101, "[0], [8], [31]"]] as const) {
  test(`WebP flags ${flags} preserve dimensions and expose numeric and display values`, async () => {
    const bytes = input.slice();
    new DataView(bytes.buffer).setUint32(20, flags, true);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/a.webp", bytes);
    for (const [numeric, tag, expected] of [[false, "WebP_Flags", display], [true, "WebP_Flags", flags], [false, "WebP_Flags#", flags]] as const) {
      const carrier = createExiftoolArguments({ files: ["a.webp"], tags: [tag, "ImageWidth", "ImageHeight"], numeric, format: "json" }, { signal });
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args: carrier.args, argumentValues: carrier,
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "a.webp", WebP_Flags: expected, ImageWidth: 2, ImageHeight: 3 }]);
    }
    assert.deepEqual(await readFuseFile(fs, "/a.webp"), bytes);
  });
}

test("WebP flags reject truncated headers and chunks outside their RIFF extent", () => {
  for (const [offset, length] of [[4, 21], [4, input.length], [16, 9], [16, input.length]]) {
    const bytes = input.slice();
    new DataView(bytes.buffer).setUint32(offset!, length!, true);
    assert.throws(() => inspectContainerOrWebp(bytes, "WEBP", new Resources({ signal })), /Invalid or truncated WebP/);
  }
  assert.throws(() => inspectContainerOrWebp(input.subarray(0, 29), "WEBP", new Resources({ signal })), /Invalid or truncated WebP/);
});

test("WebP flag decoding is admitted to work, decoded and retained budgets and checks cancellation", () => {
  const resources = new Resources({ signal });
  inspectContainerOrWebp(input, "WEBP", resources);
  for (const [limit, usage] of [["maxWork", "work"], ["maxDecodedBytes", "decoded"], ["maxRetainedBytes", "retained"]] as const) {
    assert.ok(resources.usage[usage] > 0);
    assert.throws(() => inspectContainerOrWebp(input, "WEBP", new Resources({ signal, [limit]: resources.usage[usage] - 1 })), /budget exceeded/);
  }
  const controller = new AbortController(), cancelled = new Resources({ signal: controller.signal });
  const reason = new Error("cancel WebP");
  controller.abort(reason);
  assert.throws(() => inspectContainerOrWebp(input, "WEBP", cancelled), error => error === reason);
});

test("complete tiny WebP image retains its canvas and zero flags", () => {
  // Complete 9x7 VP8 image from the repository's xmp-only.webp fixture,
  // with its optional XMP chunk removed and RIFF size/VP8X flags adjusted.
  const bytes = new Uint8Array(Buffer.from("524946464c00000057454250565038580a00000000000000080000060000565038202e000000d001009d012a0900070001402625a00274ba01f80003b000fef36997fe936789b3c4d9f248ffe52af058dd9b0000", "hex"));
  const tags = inspectContainerOrWebp(bytes, "WEBP", new Resources({ signal }))!.tags;
  assert.equal(tags.find(tag => tag.name === "WebP_Flags")?.printValue, "(none)");
  assert.deepEqual(tags.filter(tag => ["ImageWidth", "ImageHeight", "ImageSize"].includes(tag.name)).map(tag => tag.value), ["9", "7", "9x7"]);
});

test("WebP flag description matches the upstream tag label", () => {
  assert.equal(tagDescription("WebP_Flags", new Resources({ signal }), "RIFF"), "WebP Flags");
});
