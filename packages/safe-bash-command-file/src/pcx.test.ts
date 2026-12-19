import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// Recorded file 5.45 output for the 16 x 12 RGB PCX fixture.
const bytes = Buffer.from(
  "0a050108000000000f000b0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000" +
  "00031000010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000" +
  "c8d7c806c81ec8dcc819c82dc8d7c806c81ec8dcc819c82dc8d7c806c81ec8dcc819c82dc8d7c806c81ec8dcc819c82dc8d7c806c81ec8dcc819c82dc8d7c806" +
  "c81ec8dcc819c82dc81ec8f7c832c8dcc8bec819c81ec8f7c832c8dcc8bec819c81ec8f7c832c8dcc8bec819c81ec8f7c832c8dcc8bec819c81ec8f7c832c8dc" +
  "c8bec819c81ec8f7c832c8dcc8bec819",
  "hex",
);
const description = "PCX ver. 3.0 image data bounding box [0, 0] - [15, 11], 3 planes each of 8-bit colour, RLE compressed";

test("file reports the reference PCX description and MIME without a suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample", bytes);
  for (const [args, expected] of [
    [[], description], [["--mime-type"], "image/x-pcx"], [["-i"], "image/x-pcx; charset=binary"],
  ] as const) {
    const result = await run(["-b", ...args, "/sample"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected + "\n");
  }
});

test("file recognizes a split PCX header and closes stdin at the sniff cap", async () => {
  let closed = false;
  const stdin = (async function* () {
    try {
      for (const byte of bytes.subarray(0, 69)) yield Uint8Array.of(byte);
      assert.fail("read beyond the sniff cap");
    } finally { closed = true; }
  })();
  const result = await run(["-b", "-"], { limits: { maxSniffBytes: 69 } }, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, description + "\n");
  assert.equal(closed, true);
});

test("file honors the PCX sniff cap even when the bytes parameter is larger", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", bytes);
  for (const maximum of [3, 4, 69]) {
    let readBytes = 0;
    const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
      const chunk = await memory.read(...args);
      readBytes += chunk.length;
      return chunk;
    } });
    const result = await run(["-b", "--mime-type", "-P", "bytes=1000", "/sample"],
      { limits: { maxSniffBytes: maximum } }, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, maximum < 4 ? "application/octet-stream\n" : "image/x-pcx\n");
    assert.equal(readBytes, maximum);
  }
});

test("file does not infer PCX from an unrelated text file's suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.pcx", Buffer.from("ordinary text\n"));
  assert.equal((await run(["-b", "/sample.pcx"], {}, { fs })).stdout, "ASCII text\n");
  assert.equal((await run(["-b", "--mime-type", "/sample.pcx"], {}, { fs })).stdout, "text/plain\n");
});
