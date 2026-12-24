import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool preserves raw extensions directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [file, bytes, extension] of [
    ["a.png", new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64")), "PNG"],
    ["a.jpg", new Uint8Array([255,216,255,192,0,11,8,0,32,0,64,1,1,17,0,255,218,0,8,1,1,0,0,63,0,7,255,0,8,255,208,9,255,217]), "JPG"],
  ] as const) {
    await writeFuseFile(fs, "/" + file, bytes);
    for (const [command, expected] of [
      [`exiftool -s3 -n -FileTypeExtension ${file}`, extension + "\n"],
      [`value=$(exiftool -s3 -FileTypeExtension# ${file}); exiftool -p "$value" ${file}`, extension + "\n"],
      [`exiftool -s3 -FileTypeExtension ${file}`, extension.toLowerCase() + "\n"],
    ] as const) {
      const result = await shell.exec(command);
      assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
        exitCode: 0, stdout: expected, stderr: "",
      });
    }
    assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
  }
});
