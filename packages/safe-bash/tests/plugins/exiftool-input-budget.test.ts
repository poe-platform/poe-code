import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

for (const [format, bytes] of [
  ["png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64")],
  ["jpg", new Uint8Array([255, 216, 255, 217])],
] as const) {
  test(`bundled exiftool admits exactly one ${format} input extent`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, `/image.${format}`, bytes);
    for (const maxInputBytes of [bytes.length, bytes.length - 1]) {
      const shell = new Shell({ fs }).use(exiftoolCommands({ limits: { maxInputBytes } }));
      t.after(() => shell.dispose());
      const result = await shell.exec(`exiftool -s3 -FileType /image.${format}`);
      if (maxInputBytes === bytes.length) {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, format === "png" ? "PNG\n" : "JPEG\n");
      } else {
        assert.notEqual(result.exitCode, 0);
        assert.equal(result.stdout, "");
      }
    }
  });
}
