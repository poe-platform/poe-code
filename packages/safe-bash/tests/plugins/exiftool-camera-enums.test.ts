import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled exiftool preserves unknown camera labels and raw values through command substitution", async t => {
  // Big-endian IFD0 -> ExifIFD with six unknown camera SHORT enum values.
  const bytes = Uint8Array.from(Buffer.from(
    "ffd8ffe100704578696600004d4d002a00000008000187690004000000010000001a0000000000068822000300000001000a00008830000300000001000800009207000300000001000700009209000300000001007f0000a40200030000000100030000a4030003000000010002000000000000ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/camera.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const tags = ["ExposureProgram", "SensitivityType", "MeteringMode", "Flash", "ExposureMode", "WhiteBalance"];
  const selectors = tags.map(tag => "-" + tag).join(" ");
  for (const [command, expected] of [
    [`exiftool -s3 ${selectors} /camera.jpg`, "Unknown (10)\nUnknown (8)\nUnknown (7)\nUnknown (0x7f)\nUnknown (3)\nUnknown (2)\n"],
    [`exiftool -s3 -n ${selectors} /camera.jpg`, "10\n8\n7\n127\n3\n2\n"],
    [`values=$(exiftool -s3 ${tags.map(tag => "-" + tag + "#").join(" ")} /camera.jpg); printf '%s\\n' "$values"`, "10\n8\n7\n127\n3\n2\n"],
  ]) {
    const result = await shell.exec(command!);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      { exitCode: 0, stdout: expected, stderr: "" });
  }
  assert.deepEqual(await readFuseFile(fs, "/camera.jpg"), bytes);
});
