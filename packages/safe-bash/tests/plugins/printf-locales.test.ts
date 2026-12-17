import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";


test("published printf retains time locales, legacy bytes, and shell assignment", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { TZ: "UTC0" } }).use(printfCommands());
  try {
    const french = await shell.exec("LC_TIME=fr_FR.UTF-8 printf '%(%A %B)T' 1704450030");
    assert.equal(french.exitCode, 0, french.stderr);
    assert.equal(french.stderr, "");
    assert.equal(french.stdout, "vendredi janvier");
    const japanese = await shell.exec("LC_TIME=ja_JP.UTF-8 printf '%(%EY|%Od)T' 1704450030");
    assert.equal(japanese.exitCode, 0, japanese.stderr);
    assert.equal(japanese.stdout, "令和06年|五");
    const bytes = await shell.exec("value=$(LC_CTYPE=ja_JP.EUC-JP printf '%b' '\\u3042'); printf '%s' \"$value\"");
    assert.equal(bytes.exitCode, 0, bytes.stderr);
    assert.equal(bytes.stderr, "");
    assert.deepEqual(Buffer.from(bytes.stdoutBytes), Buffer.from([0xa4, 0xa2]));
    const ordinary = await shell.exec("LC_ALL=C printf '%(%F)T|%s' 0 ok");
    assert.equal(ordinary.exitCode, 0, ordinary.stderr);
    assert.equal(ordinary.stdout, "1970-01-01|ok");
  } finally { await shell.dispose(); }
});
