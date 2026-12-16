import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("csvgrep decompresses a virtual gzip file through shell redirection", async (t) => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const compressed = new Uint8Array(Buffer.from("1f8b08008ad7216b02ffcb4bcc4dd549ce2ca9e4724c49d4f1c9cf4bc9cfe30200f7f298c515000000", "hex"));
  await writeFuseFile(fs, "/data.csv.gz", compressed);
  const result = await shell.exec("csvgrep -cname -mAda /data.csv.gz > /selected.csv");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/selected.csv")), "name,city\nAda,London\n");
  assert.deepEqual(await readFuseFile(fs, "/data.csv.gz"), compressed);
});
