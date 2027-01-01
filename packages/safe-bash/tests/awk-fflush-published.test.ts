import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { awkCommands } from "../src/commands/awk/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

// Recorded GNU Awk 5.2.1 results, including the reader cursor and final bytes.
for (const writerFirst of [true, false]) test(`bundled awk fflush selects the latest direction (writer first: ${writerFirst})`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/out", Buffer.from("first\nsecond\n"));
  const program = writerFirst
    ? 'BEGIN { print "a" > out; fflush(out); print (getline x < out),x; print "b" > out; print fflush(out); print (getline x < out),x; print close(out),fflush(out),close(out) }'
    : 'BEGIN { print (getline x < out),x; print "tail" >> out; print fflush(out); print (getline x < out),x; print close(out),close(out) }';
  const result = await shell.exec(`awk -v out=out '${program}'`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, writerFirst ? "1 a\n-1\n0 a\n0 0 0\n" : "1 first\n0\n1 second\n0 0\n");
  if (writerFirst) assert.match(result.stderr, /warning: fflush: cannot flush: file `out' opened for reading, not writing/);
  else assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), writerFirst ? "a\nb\n" : "first\nsecond\ntail\n");
});
