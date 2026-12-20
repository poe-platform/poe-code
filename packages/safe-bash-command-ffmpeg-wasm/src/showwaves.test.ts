import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import cases from "./fixtures/showwaves.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg n7.0.2 avf_showwaves.c defines the two-window history and partial EOF.
// Pixels were independently checked with FFmpeg 5.1.4 WASM supplied the displayed
// n7 history: n5's original temporal behavior is deliberately not the reference.
for (const reference of cases) {
  test(`renders recorded signed-PCM showwaves frames: ${reference.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: reference.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, reference.bytes);
      assert.equal(createHash("sha256").update(output).digest("hex"), reference.sha256);
    } finally {
      await fs.destroy();
    }
  });
}
