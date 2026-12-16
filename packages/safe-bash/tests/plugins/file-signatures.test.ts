import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled file identifies Office parts following a ZIP64 entry without changing input", async () => {
  const bytes = Uint8Array.from(Buffer.from("504b03042d00000000000000000000000000ffffffffffffffff0a001400726561646d652e7478740100100003000000000000000300000000000000616263504b03041400000000000000000000000000000000000000000011000000776f72642f646f63756d656e742e786d6c", "hex"));
  const fs = await fixture({ "upload.zip": bytes });
  const shell = new Shell({ fs, cwd: "/work" }).use(fileCommands());
  try {
    for (const command of ["file -bi upload.zip", "file -bi - < upload.zip"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
      assert.equal(result.stdout, "application/vnd.openxmlformats-officedocument.wordprocessingml.document; charset=binary\n");
    }
    assert.deepEqual(await readFuseFile(fs, "/work/upload.zip"), bytes);
  } finally { await shell.dispose(); }
});

test("bundled file identifies FLAC through virtual paths and stdin without changing input", async () => {
  const bytes = Uint8Array.from(Buffer.from("664c614380000022100010000000000000000ac442f0000000000000000000000000000000000000000000", "hex"));
  const fs = await fixture({ "upload.txt": bytes, "plain": "hello\n" });
  const shell = new Shell({ fs, cwd: "/work" }).use(fileCommands());
  try {
    for (const command of ["file -bi upload.txt", "file -bi - < upload.txt"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "audio/flac; charset=binary\n");
    }
    const neighbor = await shell.exec("file -bi plain");
    assert.equal(neighbor.exitCode, 0, neighbor.stderr);
    assert.equal(neighbor.stderr, "");
    assert.equal(neighbor.stdout, "text/plain; charset=us-ascii\n");
    assert.deepEqual(await readFuseFile(fs, "/work/upload.txt"), bytes);
  } finally { await shell.dispose(); }
});
