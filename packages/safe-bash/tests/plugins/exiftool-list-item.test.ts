import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool selects Office list items directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  // Stored app.xml ZIP with TitlesOfParts [Alpha, Beta].
  const office = new Uint8Array(Buffer.from("504b030414000000000000000000dd02bb743e0100003e01000010000000646f6350726f70732f6170702e786d6c3c50726f7065727469657320786d6c6e733d22687474703a2f2f736368656d61732e6f70656e786d6c666f726d6174732e6f72672f6f6666696365446f63756d656e742f323030362f657874656e6465642d70726f706572746965732220786d6c6e733a76743d22687474703a2f2f736368656d61732e6f70656e786d6c666f726d6174732e6f72672f6f6666696365446f63756d656e742f323030362f646f6350726f7073565479706573223e3c5469746c65734f6650617274733e3c76743a766563746f722073697a653d2232222062617365547970653d226c70737472223e3c76743a6c707374723e416c7068613c2f76743a6c707374723e3c76743a6c707374723e426574613c2f76743a6c707374723e3c2f76743a766563746f723e3c2f5469746c65734f6650617274733e3c2f50726f706572746965733e504b0102140014000000000000000000dd02bb743e0100003e010000100000000000000000000000000000000000646f6350726f70732f6170702e786d6c504b050600000000010001003e0000006c0100000000", "hex"));
  await writeFuseFile(fs, "/a.docx", office);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const command of [
    "exiftool -listItem 1 -s3 -TitlesOfParts a.docx",
    'value=$(exiftool -listItem -1 -s3 -TitlesOfParts a.docx); exiftool -p "$value" a.docx',
  ]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "Beta\n");
  }
  assert.deepEqual(await readFuseFile(fs, "/a.docx"), office);
});
