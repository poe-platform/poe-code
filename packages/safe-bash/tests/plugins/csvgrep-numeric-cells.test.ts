import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

const encoder = new TextEncoder();

test("sync csvgrep formats numeric headers and retains numeric values for file matching", () => {
  assert.equal(evalSyncCsvgrep(encoder.encode('123\n"123"\n'), ["-u2", "-c1", "-m123"]), "123.0\n123\n");
  assert.equal(evalSyncCsvgrep(encoder.encode('"n"\n123\n"123.0"\n'), ["-u2", "-c1", "-fF"],
    () => encoder.encode("123.0\n")), "n\n123.0\n");
  assert.equal(evalSyncCsvgrep(encoder.encode('"n"\n123\n'), ["-u2", "-c1", "-m123"]), undefined);
});

test("bundled csvgrep preserves partial output and numeric match-file identity", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = encoder.encode('"n"\n"123"\n123\n"123.0"\n');
  await writeFuseFile(fs, "/input", input);
  await writeFuseFile(fs, "/matches", encoder.encode("123.0\n"));
  const failed = await shell.exec("csvgrep -u2 -c1 -m123 /input > /output");
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout, "");
  assert.equal(failed.stderr, "error: argument of type 'float' is not iterable\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "n\n123\n");
  const matched = await shell.exec("csvgrep -u2 -c1 -f /matches /input");
  assert.equal(matched.exitCode, 0);
  assert.equal(matched.stdout, "n\n123.0\n");
  assert.equal(matched.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
