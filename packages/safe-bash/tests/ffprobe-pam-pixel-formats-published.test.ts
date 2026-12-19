import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import cases from "./fixtures/ffprobe-pam-pixel-formats.json" with { type: "json" };

// Independent 4x2 PAM inputs and recorded FFprobe WASM 5.1.4 output.
// FFmpeg 7.0.2 pnm.c selects native-endian formats from DEPTH and MAXVAL.
for (const { name, args, inputHex, expected } of cases) {
  test(`bundled ffprobe preserves PAM stream and frame pixel formats: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(inputHex, "hex");
    const filename = args.at(-1)!;
    await writeFuseFile(fs, filename, bytes);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, filename)), bytes);
  });
}
