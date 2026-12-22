import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: luma-only means and histogram medians at two sizes.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-ssim360-chroma.json.gz", import.meta.url))).toString()) as {
  args: string[]; inputHex: string; secondHex: string; framecrc: string; stats: string;
}[];

for (const fixture of fixtures) {
  test(`bundled ssim360 omits chroma and recomputes All at ${fixture.args[7]}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
      await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), fixture.framecrc);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/stats")), fixture.stats);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), Buffer.from(fixture.inputHex, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), Buffer.from(fixture.secondHex, "hex"));
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
