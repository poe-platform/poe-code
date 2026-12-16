import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { hexdumpCommands } from "../../src/commands/hexdump/index.js";

test("bundled hexdump honors per-command locales and preserves redirected bytes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(hexdumpCommands());
  t.after(() => shell.dispose());
  const numeric = await shell.exec('LC_NUMERIC=de_DE.UTF-8 hexdump -e \'"%.2f\\n"\'', {
    stdin: new Uint8Array(new Float64Array([1.25]).buffer),
  });
  assert.deepEqual([numeric.exitCode, numeric.stdout, numeric.stderr], [0, "1,25\n", ""]);
  const bytes = await shell.exec('LC_CTYPE=de_DE.ISO-8859-1 hexdump -e \'"%_p"\' > output', {
    stdin: new Uint8Array([0xe9]),
  });
  assert.deepEqual([bytes.exitCode, bytes.stdout, bytes.stderr], [0, "", ""]);
  assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array([0xe9]));
  const canonical = await shell.exec('LC_ALL=C hd', { stdin: "A" });
  assert.deepEqual([canonical.exitCode, canonical.stdout, canonical.stderr],
    [0, "00000000  41                                                |A|\n00000001\n", ""]);
});
