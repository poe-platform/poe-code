import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool prints Office booleans and preserves raw output through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  // Stored app.xml: ScaleCrop=true and SharedDoc=false. ExifTool 13.59 prints Yes/No.
  const docx = new Uint8Array(Buffer.from("504b030414000000000000000000ce996c74a2000000a200000010000000646f6350726f70732f6170702e786d6c3c50726f7065727469657320786d6c6e733d22687474703a2f2f736368656d61732e6f70656e786d6c666f726d6174732e6f72672f6f6666696365446f63756d656e742f323030362f657874656e6465642d70726f70657274696573223e3c5363616c6543726f703e747275653c2f5363616c6543726f703e3c536861726564446f633e66616c73653c2f536861726564446f633e3c2f50726f706572746965733e504b0102140014000000000000000000ce996c74a2000000a2000000100000000000000000000000000000000000646f6350726f70732f6170702e786d6c504b050600000000010001003e000000d00000000000", "hex"));
  await writeFuseFile(fs, "/report.docx", docx);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["exiftool -s3 -ScaleCrop -SharedDoc report.docx", "Yes\nNo\n"],
    ["exiftool -n -s3 -ScaleCrop -SharedDoc report.docx", "true\nfalse\n"],
    ["exiftool -s3 -ScaleCrop# -SharedDoc report.docx", "true\nNo\n"],
    ['value=$(exiftool -s3 -ScaleCrop report.docx); exiftool -p "$value" report.docx', "Yes\n"],
  ]) {
    const result = await shell.exec(command!);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: 0, stdout, stderr: "" });
  }
  assert.deepEqual(await readFuseFile(fs, "/report.docx"), docx);
});
