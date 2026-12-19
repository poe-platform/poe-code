import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/index.js";
import { fixture } from "../commands/helpers.js";

for (const probe of [true, false]) {
  test(`bundled ${probe ? "ffprobe" : "ffmpeg"} reserves Wasm memory from the shell and releases it`, async () => {
    const fs = await fixture({ "input.raw": Uint8Array.of(1, 2, 3, 4) });
    const shell = new Shell({ fs, cwd: "/work" }).use((probe ? ffprobeCommands : ffmpegCommands)({
      limits: { memoryBytes: 256 * 1024 * 1024 }
    }));
    const script = probe
      ? "ffprobe -v error -f rawvideo -video_size 1x1 -pixel_format rgb24 -show_entries format=size -of json input.raw"
      : "ffmpeg -v error -f s16le -ar 8000 -ac 1 -i input.raw -c:a copy -f s16le pipe:1";
    try {
      await assert.rejects(shell.exec(script, { limits: { maxMemoryBytes: 256 * 1024 * 1024 } }), { name: "ShellLimitError" });
      for (let invocation = 0; invocation < 2; invocation++) {
        const result = await shell.exec(script, { limits: { maxMemoryBytes: 258 * 1024 * 1024 } });
        assert.equal(result.exitCode, 0, result.stderr);
        if (probe) assert.deepEqual(JSON.parse(result.stdout), { format: { size: "4" } });
        else assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), "01020304");
      }
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
