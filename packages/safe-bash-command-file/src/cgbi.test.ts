import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { ByteSource } from "safe-bash-contracts";
import { proxyFs, run } from "./helpers.js";

const png = Buffer.from("89504e470d0a1a0a000000044367424940000002ee48c0420000000d49484452000000010000000108060000001f15c489000000074944415463f8ffffff7f00089786810000000049454e44ae426082", "hex");
const description = "PNG image data (CgBI), 1 x 1, 8-bit/color RGBA, non-interlaced\n";

for (const width of [0, 1, 17, 64]) {
  for (const mime of [false, true]) {
    test(`file recognizes CgBI PNG ${mime ? "MIME" : "description"} from ${width ? `stdin chunks of ${width}` : "VFS"}`, async () => {
      const memory = createMemoryFuseFileSystem();
      let closed = false, consumed = 0, releases = 0;
      let signal: AbortSignal | undefined;
      try {
        await writeFuseFile(memory, "/input", png);
        const fs = proxyFs(memory, {
          async read(...args: Parameters<typeof memory.read>) {
            signal = args[4]?.signal;
            const bytes = await memory.read(...args);
            consumed += bytes.length;
            return bytes;
          },
          async release(...args: Parameters<typeof memory.release>) {
            releases++;
            assert.equal(signal?.aborted, true);
            await memory.release(...args);
          },
        });
        const stdin = (async function* () {
          const scratch = new Uint8Array(width);
          try {
            for (let offset = 0; offset < 49; offset += width) {
              scratch.set(png.subarray(offset, offset + width));
              consumed += width;
              yield scratch;
              scratch.fill(255);
            }
            assert.fail("read beyond the CgBI header");
          } finally { closed = true; }
        })();
        const result = await run(["-b", ...(mime ? ["--mime-type"] : []), width ? "-" : "/input"],
          { limits: { maxChunkBytes: 64 } }, { fs, stdin });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, mime ? "image/png\n" : description);
        assert.equal(result.stderr, "");
        assert.equal(consumed, width ? Math.ceil(49 / width) * width : 64);
        assert.equal(closed, width > 0);
        assert.equal(releases, width ? 0 : 1);
      } finally { await memory.destroy(); }
    });
  }
}

test("CgBI reads honor sniff and parameter caps at the header boundary", async () => {
  for (const maximum of [32, 48, 49]) {
    for (const parameter of [false, true]) {
      let closed = false, consumed = 0;
      const stdin = (async function* () {
        try {
          for (const byte of png) { consumed++; yield Uint8Array.of(byte); }
        } finally { closed = true; }
      })();
      const result = await run(["-b", ...(parameter ? ["-P", `bytes=${maximum}`] : []), "-"],
        { limits: { maxSniffBytes: parameter ? 100 : maximum } }, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, maximum === 49 ? description : "data\n");
      assert.equal(consumed, maximum);
      assert.equal(closed, true);
    }
  }
});

test("CgBI early completion retains input limits, cancellation and cleanup errors", async () => {
  for (const mode of ["input", "cancel", "return"] as const) {
    const controller = new AbortController();
    const failure = new Error(mode);
    let closed = false, reads = 0;
    const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
      async next() {
        assert.ok(reads < 2, "read beyond the CgBI header");
        return { done: false, value: reads++ === 0 ? png.subarray(0, 33) : png.subarray(33, 49) };
      },
      async return() {
        closed = true;
        if (mode === "cancel") controller.abort(failure);
        if (mode === "return") throw failure;
        return { done: true, value: undefined };
      },
    }; } };
    const pending = run(["-b", "-"], { limits: { maxInputBytes: mode === "input" ? 48 : 100 } },
      { stdin, signal: controller.signal });
    if (mode === "input") {
      const result = await pending;
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /input limit/);
    } else await assert.rejects(pending, error => error === failure);
    assert.equal(closed, true);
    assert.equal(reads, 2);
  }
});
