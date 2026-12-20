import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand, preloadFfmpegWasm } from "./index.js";
import fixtures from "./fixtures/avi-bitrate/expected.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg/FFprobe 7.0.2 recordings: BGR24 bytes (31 * i + 17) % 256 at 4 fps,
// -vf null or setpts=N*N -fps_mode passthrough -c:v rawvideo -f avi.
// Fractional bitrates truncate; integral bitrates, container size and duration stay exact.
for (const fixture of fixtures) {
  test(`FFprobe truncates AVI container bitrate: ${fixture.file}`, async t => {
    const bytes = readFileSync(new URL(`./fixtures/avi-bitrate/${fixture.file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.avi", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries",
        "format=duration,size,bit_rate", "-of", "json", "/in.avi"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(JSON.parse(output), { format: fixture.expected });
  });
}
