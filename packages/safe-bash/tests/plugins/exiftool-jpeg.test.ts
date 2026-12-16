import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads JPEG GPS directories through the shell", async t => {
  // ExifTool 13.59 EXIF/GPS metadata and frame, with unrelated JPEG segments removed.
  const bytes = Buffer.from("/9j/4QC0RXhpZgAATU0AKgAAAAgAAwEPAAIAAAAHAAAAMgITAAMAAAABAAEAAIglAAQAAAABAAAAOgAAAABDYW1lcmEAAAAFAAAAAQAAAAQCAwAAAAEAAgAAAAJOAAAAAAIABQAAAAMAAAB8AAMAAgAAAAJFAAAAAAQABQAAAAMAAACUAAAAAAAAAAwAAAABAAAAHgAAAAEAAAAAAAAAAQAAACoAAAABAAAADwAAAAEAAAAAAAAAAf/AABEIAFAAeAMBIgACEQEDEQH/2Q==", "base64");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -n -Make -GPSLatitude -GPSLongitude /photo.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/photo.jpg", Make: "Camera", GPSLatitude: 12.5, GPSLongitude: 42.25 }]);
  assert.deepEqual(await readFuseFile(fs, "/photo.jpg"), new Uint8Array(bytes));
});
