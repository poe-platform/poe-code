import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, lineEndingCommands, readFuseFile, Shell, writeFuseFile } from "../../src/index.js";

for (const [chunkSize, maxBufferedBytes] of [[4, 188], [16, 196]] as const) {
  test(`bundled file publication shares the configured buffer budget: ${chunkSize}/${maxBufferedBytes}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in", new TextEncoder().encode("AB"));
    const create = fs.createAnonymous!.bind(fs);
    let staging: Awaited<ReturnType<typeof create>> | undefined;
    fs.createAnonymous = async (...args) => staging = await create(...args);
    const read = fs.read.bind(fs);
    const requests: number[] = [];
    fs.read = async (ino, fh, position, maximum, options) => {
      if (ino === staging?.ino) requests.push(maximum);
      return read(ino, fh, position, maximum, options);
    };
    const shell = new Shell({ fs }).use(lineEndingCommands({ limits: { chunkSize, maxBufferedBytes } }));
    try {
      const result = await shell.exec("dos2unix -q in");
      assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
        exitCode: 0, stdout: "", stderr: "",
      });
      assert.deepEqual(requests, [4, 4]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/in")), "AB");
    } finally { await shell.dispose(); }
  });
}
