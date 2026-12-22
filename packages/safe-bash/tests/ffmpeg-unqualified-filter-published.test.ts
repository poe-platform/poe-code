import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2-static recordings: 4224 mono PCM16 samples at 8 kHz.
const input = Buffer.alloc(44 + 8448);
Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex").copy(input);
for (let i = 0; i < 4224; i++) input.writeInt16LE(2 * (i - 2112), 44 + i * 2);

for (const option of ["-filter", "-filter:a"]) {
  for (const [gain, hash] of [
    ["1", "a2f6fadd54a75b2fac52b7a60151ffa2fcf033094bbd5a37883f3c4294960772"],
    ["0.5", "2f8787652c18aed70ca6142977215aefb815e295a5bcc94559714e2823e54d52"]
  ]) {
    test(`bundled FFmpeg applies ${option} volume=${gain} to the sole audio output`, async () => {
      const fs = createMemoryFuseFileSystem();
      let reserved = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y", "-i", "/in", option, `volume=${gain}`, "-f", "s16le", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = await readFuseFile(fs, "/out");
        assert.equal(output.byteLength, 8448);
        assert.equal(createHash("sha256").update(output).digest("hex"), hash);
        assert.equal(reserved, 0);
      } finally { await fs.destroy(); }
    });
  }
}
