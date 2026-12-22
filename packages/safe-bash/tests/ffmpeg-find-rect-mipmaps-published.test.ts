import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: pyramid refinement loses the partial 32x32 match
// at depth 3; both depths retain exact/inverted matches and every input frame.
const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-find-rect-mipmaps.json.gz", import.meta.url))).toString()) as {
  size: number; inputHex: string; objectHex: string; args: string[]; metadata: Record<string, string>;
}[];

for (const recording of recordings) for (const mipmaps of [1, 3]) {
  test(`bundled find_rect refines ${recording.size}x${recording.size} matches with mipmaps=${mipmaps}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recording.inputHex, "hex");
    const object = Buffer.from(recording.objectHex, "hex");
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/one.pgm", object);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args.map(arg => arg.replace("mipmaps=3", `mipmaps=${mipmaps}`)),
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/stats")), recording.metadata[mipmaps]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/one.pgm")), object);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
