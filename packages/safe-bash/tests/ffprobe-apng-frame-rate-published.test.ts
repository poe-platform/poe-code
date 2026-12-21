import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixtures from "./fixtures/apng-frame-rate.json" with { type: "json" };

// Recorded FFprobe 7.0.2. Three and twelve frames distinguish short-stream
// cadence estimation from clock fallback, independently of average frame rate.
for (const { name, inputHex, stream } of fixtures) {
  test(`bundled FFprobe preserves APNG nominal frame rate for ${name}`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/clip.png", bytes);
      const args = ["-v", "error", "-f", "apng", "-count_packets", "-show_entries",
        "stream=time_base,r_frame_rate,avg_frame_rate,duration_ts,nb_frames,nb_read_packets",
        "-of", "json", "/clip.png"];
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), { programs: [], stream_groups: [], streams: [stream] });
      assert.ok(bytes.equals(await readFuseFile(fs, "/clip.png")));
    } finally { await fs.destroy(); }
  });
}
