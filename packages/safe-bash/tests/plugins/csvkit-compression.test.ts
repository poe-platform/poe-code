import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvkit opens bzip2/xz text and reports corrupt gzip errors", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  const streams = {
    bz2: "QlpoOTFBWSZTWUuwrDEAAAldgAAQAAUCICAAKieYACAAIpo2oGMoUwAE047WZwBPkpJo9Cj4u5IpwoSCXYVhiA==",
    xz: "/Td6WFoAAATm1rRGAgAhARYAAAB0L+WjAQAVbmFtZSxzY29yZQpBbGljZSw5NS41CgAAAPk7AzPlL1FxAAEuFlYJVd8ftvN9AQAAAAAEWVo="
  };
  for (const [extension, encoded] of Object.entries(streams)) {
    const bytes = new Uint8Array(Buffer.from(encoded, "base64"));
    const path = `/input.csv.${extension}`;
    await writeFuseFile(fs, path, bytes);
    const result = await shell.exec(`csvcut -c name ${path}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "name\nAlice\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, path), bytes);
  }
  await writeFuseFile(fs, "/bad.gz", Uint8Array.of(1, 2));
  const failure = await shell.exec("csvcut -c 1 /bad.gz");
  assert.equal(failure.exitCode, 1);
  assert.equal(failure.stdout, "");
  assert.equal(failure.stderr, "BadGzipFile: Not a gzipped file (b'\\x01\\x02')\n");
});
