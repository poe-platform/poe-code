import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// FILE5_45 animation rules: real HEIC images and signature-only ftyp boxes.
const samples: [string, Uint8Array, string][] = [
  ["8-bit HEIC", readFileSync(new URL("./fixtures/depth8.heic", import.meta.url)), "image/heic"],
  ["10-bit HEIC", readFileSync(new URL("./fixtures/depth10.heic", import.meta.url)), "image/heic"],
];
for (const [brand, mime] of [["mif1", "image/heif"], ["msf1", "image/heif-sequence"], ["hevc", "image/heic-sequence"]] as const) {
  const bytes = Buffer.from("000000186674797068656963000000006d69663168656963", "hex");
  bytes.write(brand, 8);
  samples.push([brand, bytes, mime]);
}

for (const [name, bytes, mime] of samples) {
  test(`file identifies extensionless ${name} with HEIF description and exact MIME`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/sample", bytes);
    const description = `ISO Media, HEIF Image${mime.endsWith("-sequence") ? " Sequence" : ""}`;
    for (const [args, expected] of [[[], description], [["--mime-type"], mime]] as const) {
      const result = await run(["-b", ...args, "/sample"], {}, { fs });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected + "\n");
    }
  });
}

test("file recognizes a HEIC prefix within the sniff cap and keeps truncated headers generic", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", samples[0]![1]);
  for (const maximum of [15, 16]) {
    let readBytes = 0;
    const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
      const bytes = await memory.read(...args);
      readBytes += bytes.length;
      return bytes;
    } });
    const result = await run(["-b", "--mime-type", "-P", "bytes=1000", "/sample"],
      { limits: { maxSniffBytes: maximum } }, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, maximum === 16 ? "image/heic\n" : "application/octet-stream\n");
    assert.equal(readBytes, maximum);
  }
});

test("file never guesses HEIF from a filename", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.heic", Buffer.from("ordinary text\n"));
  const result = await run(["-b", "--mime-type", "/sample.heic"], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "text/plain\n");
});
