import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool decodes Office text directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  // Stored docProps/core.xml with Title _x0041_; no document body is needed.
  const docx = new Uint8Array(Buffer.from("504b0304140000000000000000006781e90bc2000000c200000011000000646f6350726f70732f636f72652e786d6c3c63703a636f726550726f7065727469657320786d6c6e733a63703d22687474703a2f2f736368656d61732e6f70656e786d6c666f726d6174732e6f72672f7061636b6167652f323030362f6d657461646174612f636f72652d70726f706572746965732220786d6c6e733a64633d22687474703a2f2f7075726c2e6f72672f64632f656c656d656e74732f312e312f223e3c64633a7469746c653e5f78303034315f3c2f64633a7469746c653e3c2f63703a636f726550726f706572746965733e504b01021400140000000000000000006781e90bc2000000c2000000110000000000000000000000000000000000646f6350726f70732f636f72652e786d6c504b050600000000010001003f000000f10000000000", "hex"));
  await writeFuseFile(fs, "/report.docx", docx);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const command of [
    "exiftool -s3 -Title report.docx",
    'value=$(exiftool -s3 -Title report.docx); exiftool -p "$value" report.docx',
  ]) {
    const result = await shell.exec(command);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: 0, stdout: "A\n", stderr: "" });
  }
  assert.deepEqual(await readFuseFile(fs, "/report.docx"), docx);
});
