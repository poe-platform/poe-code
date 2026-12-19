import assert from "node:assert/strict";
import test from "node:test";
import { getDefaultMediaRegistry } from "safe-bash-command-ffprobe/media";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/portable.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe enforces retained input memory limits and retires its charges", async () => {
  const wav = getDefaultMediaRegistry().astPlugins.find(plugin => plugin.formatName === "wav")!;
  for (const maxMemoryBytes of [1, 6]) {
    const fs = await fixture({ "input.wav": Uint8Array.of(1, 2, 3) });
    let currentMemoryBytes: number | undefined;
    let peakMemoryBytes: number | undefined;
    const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands({
      limits: { maxMemoryBytes },
      onMetrics(stats) { ({ currentMemoryBytes, peakMemoryBytes } = stats); },
      asts: [{ ...wav, async probeRecords(source) {
        assert.deepEqual(await source.read(0, 3), Uint8Array.of(1, 2, 3));
        return { streams: [], chapters: [], format: {
          filename: "input.wav", nb_streams: 0, nb_programs: 0, nb_stream_groups: 0,
          format_name: "wav", format_long_name: "WAV", start_time: "0", probe_score: 100
        } };
      } }]
    }));
    try {
      // Empty text output keeps the six-byte cap focused on retained input memory.
      const result = await shell.exec("ffprobe -f wav -show_streams input.wav");
      assert.equal(result.exitCode, maxMemoryBytes === 1 ? 1 : 0, result.stderr);
      if (maxMemoryBytes === 1) assert.match(result.stderr, /maxMemoryBytes/);
      else {
        assert.equal(result.stdout, "");
        assert.equal(currentMemoryBytes, 0);
        assert.equal(peakMemoryBytes, 6);
      }
    } finally { await shell.dispose(); }
  }
});
