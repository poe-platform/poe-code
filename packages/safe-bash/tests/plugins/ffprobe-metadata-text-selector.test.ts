import assert from "node:assert/strict";
import test from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { getDefaultMediaRegistry } from "safe-bash-command-ffprobe/media";
import { Shell } from "../../src/shell/index.js";
import { ffprobeCommands } from "../../src/commands/ffprobe/portable.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffprobe selects scalar and retained metadata through the shell", async t => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] });
  const wav = getDefaultMediaRegistry().astPlugins.find(plugin => plugin.formatName === "wav")!;
  const probe = wav.probe(bytes, { showPackets: true });
  const fs = await fixture({ "input.wav": bytes });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffprobeCommands({ asts: [{ ...wav,
    async probeRecords() {
      return {
        ...probe,
        streams: (async function* () {
          yield { ...probe.streams[0]!, tags: { language: "eng" } };
          yield { ...probe.streams[0]!, index: 1, tags: {
            language: { kind: "text" as const, async *chunks() { yield "en"; yield "g"; } }
          } };
        })(),
        packets: [probe.packets![0]!, { ...probe.packets![0]!, stream_index: 1 }]
      };
    }
  }] }));
  t.after(() => shell.dispose());
  const result = await shell.exec("ffprobe -select_streams m:language:eng -show_entries stream=index:packet=stream_index -of json input.wav");
  assert.equal(result.exitCode, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.streams, [{ index: 0 }, { index: 1 }]);
  assert.deepEqual(report.packets, [{ stream_index: 0 }, { stream_index: 1 }]);
});
