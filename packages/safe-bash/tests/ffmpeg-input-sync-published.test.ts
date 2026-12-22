import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Exact PCM Matroska sources and decoded packet tuples recorded with FFmpeg 7.0.2.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-input-sync.json.gz", import.meta.url))).toString()) as {
  inputHex: string; files: Record<string, string>; cases: { args: string[]; packets: number[][] }[];
};

for (const { args, packets } of fixture.cases) {
  test(`bundled ffmpeg preserves PCM packet synchronization with -isync ${args[6]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    for (const [path, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    for (const commandArgs of [args, ["-v", "error", "-i", "/out", "-map", "0", "-f", "framecrc", "/crc"]]) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), args: commandArgs,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
    }
    const report = new TextDecoder().decode(await readFuseFile(fs, "/crc"));
    assert.deepEqual(report.trim().split("\n").filter(line => !line.startsWith("#"))
      .map(line => line.split(",").map(Number)), packets);
  });
}
