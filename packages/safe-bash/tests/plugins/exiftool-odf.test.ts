import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool identifies a renamed OpenDocument presentation", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(Buffer.from("UEsDBBQAAAAAAAAAAAAzJqyoLwAAAC8AAAAIAAAAbWltZXR5cGVhcHBsaWNhdGlvbi92bmQub2FzaXMub3BlbmRvY3VtZW50LnByZXNlbnRhdGlvblBLAwQUAAAAAAAAAAAA/QGxHwQAAAAEAAAACwAAAGNvbnRlbnQueG1sPHIvPlBLAQIUABQAAAAAAAAAAAAzJqyoLwAAAC8AAAAIAAAAAAAAAAAAAAAAAAAAAABtaW1ldHlwZVBLAQIUABQAAAAAAAAAAAD9AbEfBAAAAAQAAAALAAAAAAAAAAAAAAAAAFUAAABjb250ZW50LnhtbFBLBQYAAAAAAgACAG8AAACCAAAAAAA=", "base64"));
  await writeFuseFile(fs, "/renamed.odt", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -FileType -MIMEType renamed.odt");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "renamed.odt", FileType: "ODP", MIMEType: "application/vnd.oasis.opendocument.presentation" }]);
  const substitution = await shell.exec('type=$(exiftool -s3 -FileType renamed.odt); exiftool -p "$type" renamed.odt');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stderr, "");
  assert.equal(substitution.stdout, "ODP\n");
  assert.deepEqual(await readFuseFile(fs, "/renamed.odt"), bytes);
});
