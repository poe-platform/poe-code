import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool preserves IPTC JSON string and number types", async t => {
  // Independent IIM datasets inside an even-padded Photoshop APP13 resource.
  const fields = [[5, "123"], [80, "true"], [105, "true"], [120, "123"]] as const;
  const iim = [28, 2, 0, 0, 2, 0, 4, ...fields.flatMap(([id, value]) =>
    [28, 2, id, 0, value.length, ...new TextEncoder().encode(value)])];
  const payload = [...new TextEncoder().encode("Photoshop 3.0\0"),
    56, 66, 73, 77, 4, 4, 0, 0, 0, 0, 0, iim.length, ...iim, ...(iim.length % 2 ? [0] : [])];
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", Uint8Array.from([
    255, 216, 255, 237, 0, payload.length + 2, ...payload, 255, 217,
  ]));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -ObjectName -By-line -Headline -Caption-Abstract -ApplicationRecordVersion /image.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/image.jpg", ObjectName: "123",
    "By-line": "true", Headline: "true", "Caption-Abstract": "123", ApplicationRecordVersion: 4 }]);
});
