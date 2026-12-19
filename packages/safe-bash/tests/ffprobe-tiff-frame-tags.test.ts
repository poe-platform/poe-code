import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import cases from "./fixtures/tiff-frame-tags.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 output for independent 4x2 single-strip TIFFs.
// Keep the explicit frame parent to isolate tag extraction from section selection.
for (const { name, inputHex, args, expected } of cases) {
  test(`bundled ffprobe preserves TIFF frame tags: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, args.at(-1)!, Buffer.from(inputHex, "hex"));
      const chunks: Uint8Array[] = [];
      let diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args, cwd: "/", env: {}, fs,
        signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write(chunk) { chunks.push(chunk.slice()); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), expected);
    } finally { await fs.destroy(); }
  });
}
