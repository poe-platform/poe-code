import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";

const label = "RIFF (little-endian) data, Web/P image";
const vp8 = Buffer.from("52494646320000005745425056503820260000009001009d012a0100010001402625880274ba00039800fef9e703d7c014fd9fed4c12464e4000", "hex");
const samples = [
  [vp8, `${label}, VP8 encoding, 1x1, Scaling: [none]x[none], YUV color, decoders should clamp`],
  [Buffer.from("524946461e000000574542505650384c110000002f000000000750912695a1ff81", "hex"), label],
  [Buffer.from("524946464e00000057454250565038580a00000010000000000000000000414c50", "hex"), label],
] as const;

test("file describes WebP virtual paths and 1/17/64-byte stdin chunks with unchanged MIME output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [header, description] of samples) {
      const bytes = Buffer.concat([header, Buffer.alloc(256)]);
      await writeFuseFile(fs, "/input", bytes);
      for (const [args, expected] of [[[], description], [["--mime-type"], "image/webp"], [["--mime"], "image/webp; charset=binary"]] as const) {
        const named = await run(["-b", ...args, "/input"], {}, { fs });
        assert.equal(named.exitCode, 0);
        assert.equal(named.stderr, "");
        assert.equal(named.stdout, expected + "\n");
        for (const chunkSize of [1, 17, 64]) {
          let consumed = 0;
          let closed = false;
          const stdin = (async function* () {
            try {
              for (let offset = 0; offset < bytes.length; offset += chunkSize) {
                const chunk = bytes.subarray(offset, offset + chunkSize);
                consumed += chunk.length;
                yield chunk;
              }
              assert.fail("read the entire WebP stream");
            } finally { closed = true; }
          })();
          const streamed = await run(["-b", ...args, "-"], {}, { stdin });
          assert.equal(streamed.exitCode, 0);
          assert.equal(streamed.stderr, "");
          assert.equal(streamed.stdout, expected + "\n");
          assert.equal(consumed, Math.ceil(33 / chunkSize) * chunkSize);
          assert.equal(closed, true);
        }
      }
    }
  } finally { await fs.destroy(); }
});

test("file preserves WebP short-prefix fallback and both sniff and parameter caps", async () => {
  for (const [length, expected] of [[16, label], [25, label], [26, label + ", VP8 encoding"], [30, samples[0][1]]] as const) {
    for (const [args, maximum] of [[[], length], [["-P", `bytes=${length}`], 4096]] as const) {
      const result = await run(["-b", ...args, "-"], { limits: { maxSniffBytes: maximum } }, { stdin: toByteSource(vp8) });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected + "\n");
    }
  }
});
