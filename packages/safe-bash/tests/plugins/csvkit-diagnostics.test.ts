import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvkit preserves verbose failure status and redirected diagnostics", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("csvcut -v missing.csv 2> /error");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/error")),
    "Traceback (most recent call last):\nFileNotFoundError: [Errno 2] No such file or directory: 'missing.csv'\n");
});

test("bundled csvkit writes warnings separately from converted CSV", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  const input = new TextEncoder().encode("a,a,\nx,y,z\n");
  await writeFuseFile(fs, "/input.csv", input);
  const result = await shell.exec("in2csv -I -y1 /input.csv > /output.csv 2> /warnings");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.csv")), "a,a_2,c\nx,y,z\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/warnings")),
    "agate/table/from_csv.py:83: RuntimeWarning: Error sniffing CSV dialect: Could not determine delimiter\n  kwargs['dialect'] = csv.Sniffer().sniff(sample)\n" +
    'agate/utils.py:288: DuplicateColumnWarning: Column name "a" already exists in Table. Column will be renamed to "a_2".\n  warn_duplicate_column(new_value, final_value)\n' +
    'agate/utils.py:272: UnnamedColumnWarning: Column 2 has no name. Using "c".\n  warn_unnamed_column(i, new_value)\n');
  assert.deepEqual(await readFuseFile(fs, "/input.csv"), input);
});
