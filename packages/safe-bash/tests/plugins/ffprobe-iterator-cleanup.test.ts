import assert from "node:assert/strict";
import test from "node:test";
import { getDefaultMediaRegistry } from "safe-bash-command-ffprobe/media";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/portable.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe preserves packet failure when frame cleanup also fails", async t => {
  const fs = await fixture({ "input.wav": Uint8Array.of(1) });
  const wav = getDefaultMediaRegistry().astPlugins.find(plugin => plugin.formatName === "wav")!;
  let packetsClosed = 0, framesClosed = 0;
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands({
    asts: [{ ...wav, async probeRecords() {
      return {
        format: { filename: "input.wav", nb_streams: 0, nb_programs: 0, nb_stream_groups: 0, format_name: "wav", format_long_name: "WAV", start_time: "0", probe_score: 100 },
        streams: [], chapters: [],
        packets: { async *[Symbol.asyncIterator]() {
          try {
            yield { codec_type: "video" as const, stream_index: 0, pts: 0, pts_time: "0", dts: 0, dts_time: "0", size: "1", pos: "0", flags: "K_" };
            throw new Error("packet failure");
          } finally { packetsClosed++; }
        } },
        frames: { async *[Symbol.asyncIterator]() {
          try { yield { media_type: "video" as const, stream_index: 0, pts: 1, pts_time: "1", pkt_dts: 1 }; }
          finally {
            framesClosed++;
            // eslint-disable-next-line no-unsafe-finally
            throw new Error("frame close failure");
          }
        } }
      };
    } }]
  }));
  t.after(() => shell.dispose());
  const result = await shell.exec("ffprobe -f wav -show_packets -show_frames -of json input.wav");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /packet failure/);
  assert.doesNotMatch(result.stderr, /frame close failure/);
  assert.equal(packetsClosed, 1);
  assert.equal(framesClosed, 1);
});
