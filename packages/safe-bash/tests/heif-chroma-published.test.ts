import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import sharp from "@poe-code/image-ast";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

test("the bundled ImageMagick command writes unsubsampled HEIC color", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  const result = await createMagickCommand().execute({ command: "magick",
    args: ["-size", "8x6", "xc:red", "-depth", "8", "-quality", "75", "-define", "heic:chroma=444", "/out.heic"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const bytes = Buffer.from(await readFuseFile(fs, "/out.heic")), offset = bytes.indexOf("hvcC");
  assert.ok(offset > 0);
  assert.equal(bytes[offset + 20]! & 3, 3);
});

test("the selected Sharp runtime forwards HEIC chroma options", () => {
  const bytes = Buffer.from(sharp({ create: { width: 8, height: 6, channels: 3, background: "red" } })
    .heic({ chromaSubsampling: "4:4:4" }).toBufferSync());
  const offset = bytes.indexOf("hvcC");
  assert.ok(offset > 0);
  assert.equal(bytes[offset + 20]! & 3, 3);
});
