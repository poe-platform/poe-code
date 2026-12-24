import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool uses native PNG Title JSON scalars and explicit quoting", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAC3RFWHRUaXRsZQBIZWxsb83PwM8AAAARdEVYdERlc2NyaXB0aW9uAFdvcmxkC2fZ1QAAAAxJREFUeJxj+M/AAAADAQEAyf6S7wAAAABJRU5ErkJggg==", "base64"));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const write = await shell.exec("exiftool -overwrite_original -Title=123 /input.png");
  assert.equal(write.exitCode, 0, write.stderr);
  // Recorded ExifTool 13.59 outputs; -n does not force JSON text quoting.
  for (const [flags, expected] of [["-n", 123], ["-api StructFormat=JSONQ", "123"]] as const) {
    const result = await shell.exec(`exiftool -j ${flags} -Title /input.png`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/input.png", Title: expected }]);
  }
});
