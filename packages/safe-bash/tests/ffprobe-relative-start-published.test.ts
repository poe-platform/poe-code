import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2: WAV has no initial timestamp for relative seeks.
const wav = Buffer.alloc(44 + 6144);
Buffer.from("524946462418000057415645666d74201000000001000100401f0000803e0000020010006461746100180000", "hex").copy(wav);

for (const explicit of [false, true]) test(`bundled FFprobe relative WAV seeks (explicit=${explicit})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", wav);
    for (const [interval, selector, expected] of [
      ["+0%+#1", "", undefined], ["+64ms%+#1", "", undefined],
      ["%+#1,+0%+#1", "v", undefined],
      ["64ms%+#1", "", [512]], ["%+#1,+64ms%+#1", "", [0, 1024]]
    ] as const) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: wav.length, maxOutputBytes: 8192, memoryBytes: 32 * 1024 * 1024
      } }).execute({
        command: "ffprobe", args: ["-v", "error", "-read_intervals", interval,
          ...(explicit ? ["-f", "wav"] : []), ...(selector ? ["-select_streams", selector] : []),
          "-show_entries", "packet=pts", "-of", "json", "/in.wav"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, expected ? 0 : 1, `${interval}: ${stderr}`);
      if (expected) assert.deepEqual(JSON.parse(stdout).packets, expected.map(pts => ({ pts })));
      else assert.ok(stderr.includes("Could not seek to relative position since current timestamp is not defined"), stderr);
    }
  } finally { await fs.destroy(); }
});
