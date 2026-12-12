import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand } from "./index.js";

const pcm = Buffer.alloc(32);
for (let index = 8; index < 12; index++) pcm.writeInt16LE(8000, index * 2);
const input = encodeWav({ sampleRate: 8, channels: [Float64Array.from(
  { length: 16 }, (_, index) => pcm.readInt16LE(index * 2) / 32768
)] });
// Events and untouched PCM verified with FFmpeg n9.0.2-39-g7adfbe40dc-20261031
// at quiet, error, warning and info levels.
const events = [
  "silence_start: 0",
  "silence_end: 1 | silence_duration: 1",
  "silence_start: 1.5",
  "silence_end: 2 | silence_duration: 0.5"
];

async function run(levelArgs: readonly string[], graph = false) {
  const fs = Volume.fromJSON({});
  fs.writeFileSync("/in.wav", input);
  let stderr = "";
  const stdout: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-hide_banner", "-nostats", ...levelArgs, "-i", "/in.wav",
      ...(graph ? ["-filter_complex", "[0:a]silencedetect=d=0.25[out]", "-map", "[out]"]
        : ["-af", "silencedetect=d=0.25"]), "-f", "s16le", "-"],
    cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, fs);
  assert.deepEqual(fs.readFileSync("/in.wav"), Buffer.from(input));
  return { exitCode: result.exitCode, stderr, stdout: Buffer.concat(stdout) };
}

for (const option of ["-v", "-loglevel"]) {
  for (const [level, reports] of [
    ["quiet", false], ["error", false], ["warning", false], ["24", false],
    ["info", true], ["32", true], ["verbose", true], ["", true]
  ] as const) {
    for (const graph of [false, true]) {
      it(`silencedetect respects ${option} ${level || "(default)"} (${graph ? "graph" : "simple"})`, async () => {
        const result = await run(level ? [option, level] : [], graph);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(result.stdout, pcm);
        assert.deepEqual(result.stderr.trim().split("\n").filter(line => line.includes("silence_")),
          reports ? events.map(line => `[silencedetect @ 0] ${line}`) : []);
      });
    }
  }
}
