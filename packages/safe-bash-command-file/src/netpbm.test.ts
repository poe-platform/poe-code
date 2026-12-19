import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { classify } from "./classify.js";
import { proxyFs, run } from "./helpers.js";

// Exact 16 x 12 binary image bytes; expectations follow file 5.45.
const cases = [
  ["bitmap", Buffer.concat([Buffer.from("P4\n16 12\n"), Buffer.from("ff00".repeat(12), "hex")])],
  ["greymap", Buffer.concat([Buffer.from("P5\n16 12\n255\n"), Buffer.from(("45".repeat(8) + "a2".repeat(8)).repeat(6) + ("38".repeat(8) + "d4".repeat(8)).repeat(6), "hex")])],
  ["pixmap", Buffer.concat([Buffer.from("P6\n16 12\n255\n"), Buffer.from(("d71e19".repeat(8) + "06dc2d".repeat(8)).repeat(6) + ("1e32be".repeat(8) + "f7dc19".repeat(8)).repeat(6), "hex")])],
] as const;

for (const [kind, bytes] of cases) {
  test(`extensionless Netpbm ${kind} has binary MIME and human description`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/sample", bytes);
    const description = `Netpbm image data, rawbits, ${kind}`;
    const mime = `image/x-portable-${kind}`;
    assert.deepEqual(classify(bytes, true), { description, mime, encoding: "binary" });
    for (const [args, expected] of [[[], description], [["--mime-type"], mime], [["-i"], `${mime}; charset=binary`]] as const) {
      const result = await run(["-b", ...args, "/sample"], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
    }
  });

  test(`Netpbm ${kind} closes split header streams before reading the payload`, async () => {
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of bytes.subarray(0, 33)) yield Uint8Array.of(byte);
        assert.fail("read beyond the conclusive prefix");
      } finally { closed = true; }
    })();
    const result = await run(["-bi", "-"], {}, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `image/x-portable-${kind}; charset=binary\n`);
    assert.equal(closed, true);
  });

  test(`Netpbm ${kind} respects sniff limits at the signature boundary`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/sample", bytes);
    for (const maximum of [2, 3]) {
      let readBytes = 0;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const chunk = await memory.read(...args);
        readBytes += chunk.length;
        return chunk;
      } });
      const result = await run(["-b", "--mime-type", "-P", "bytes=100", "/sample"], { limits: { maxSniffBytes: maximum } }, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, maximum === 2 ? "text/plain\n" : `image/x-portable-${kind}\n`);
      assert.equal(readBytes, maximum);
    }
  });
}

test("file ignores a misleading pbm suffix on unrelated text", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.pbm", Buffer.from("ordinary text\n"));
  assert.equal((await run(["-b", "/sample.pbm"], {}, { fs })).stdout, "ASCII text\n");
  assert.equal((await run(["-b", "--mime-type", "/sample.pbm"], {}, { fs })).stdout, "text/plain\n");
});
