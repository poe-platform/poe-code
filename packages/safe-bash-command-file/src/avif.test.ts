import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// Signature recognition only; these tiny ftyp boxes are not decodable images.
const header = Buffer.from("00000018667479706176696600000000617669666d696631", "hex");

for (const brand of ["avif", "avis"]) {
  test(`file recognizes extensionless ${brand} by description and MIME`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = Buffer.from(header);
    bytes.write(brand, 8);
    await writeFuseFile(fs, "/sample", bytes);
    for (const [args, expected] of [
      [[], `ISO Media, AVIF Image${brand === "avis" ? " Sequence" : ""}`],
      [["--mime-type"], "image/avif"],
    ] as const) {
      const result = await run(["-b", ...args, "/sample"], {}, { fs });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected + "\n");
    }
  });
}

test("file recognizes an AVIF prefix without exceeding the sniff cap", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", header);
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
    assert.equal(result.stdout, maximum === 16 ? "image/avif\n" : "application/octet-stream\n");
    assert.equal(readBytes, maximum);
  }
});

test("file does not guess AVIF from filenames or compatible brands", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(header);
  bytes.write("mif3", 8);
  await writeFuseFile(fs, "/sample", bytes);
  await writeFuseFile(fs, "/sample.avif", Buffer.from("ordinary text\n"));
  for (const [path, mime] of [["/sample", "application/octet-stream"], ["/sample.avif", "text/plain"]] as const) {
    const result = await run(["-b", "--mime-type", path], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, mime + "\n");
  }
});
