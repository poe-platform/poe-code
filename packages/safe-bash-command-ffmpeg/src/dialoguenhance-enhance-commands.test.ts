import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseWav } from "@poe-code/mp4-ast";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";

const input = readFileSync(new URL("./fixtures/dialoguenhance-commands.wav", import.meta.url));

async function render(filter: string, complex = false) {
  const volume = Volume.fromJSON({});
  volume.writeFileSync("/in.wav", input);
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-i", "/in.wav", ...(complex
      ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
    "-c:a", "pcm_s16le", "/out.wav"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  return parseWav(volume.readFileSync("/out.wav") as Buffer).tracks[0]!.decodedAudio!.channelData;
}

// Recorded FFmpeg 5.1.4 PCM16 center samples, stereo at 8 kHz.
const frames = [1536, 2047, 2048, 2049, 2304, 2560, 2801, 3072, 3600, 4095];
for (const target of ["dialoguenhance", "dialoguenhance@d"]) {
  for (const [time, first, expected] of [
    [0, 1536, [2503, 3920, 6067, 7979, 6758, 6525, -5522, 5186, -3090, 2739]],
    [0.256, 2049, [0, 0, 0, 1, 476, 1413, -2459, 3581, -3090, 2739]]
  ] as const) {
    it(`applies ${target} enhance at ${time} while retaining overlap and detection`, async () => {
      const channels = await render(`asendcmd=c='${time} ${target} enhance 2',dialoguenhance@d=original=0:enhance=0`);
      const center = channels[2]!;
      assert.equal(center.length, 4096);
      assert.equal(center.findIndex(value => value !== 0), first);
      for (const [index, frame] of frames.entries()) {
        assert.ok(Math.abs(center[frame]! * 32768 - expected[index]!) <= 1, `center frame ${frame}`);
      }
      const source = parseWav(input).tracks[0]!.decodedAudio!.channelData;
      for (let channel = 0; channel < 2; channel++) {
        for (let frame = 0; frame < 4096; frame++) {
          assert.equal(channels[channel]![frame], frame < 1536 ? 0 : source[channel]![frame - 1536]);
        }
      }
    });
  }
}

for (const value of ["0", "1/2", "2", "3"]) {
  it(`matches static enhance=${value} for a time-zero command`, async () => {
    assert.deepEqual(
      await render(`asendcmd=c='0 dialoguenhance@d enhance ${value}',dialoguenhance@d=original=0:enhance=1`),
      await render(`dialoguenhance@d=original=0:enhance=${value}`)
    );
  });
}

for (const command of ["dialoguenhance@other enhance 2", "dialoguenhance@d enhance 1", "dialoguenhance@d enhance -1", "dialoguenhance@d enhance 4", "dialoguenhance@d enhance 1/0", "dialoguenhance@d enhance invalid"]) {
  it(`preserves the gain for ${command}`, async () => {
    assert.deepEqual(
      await render(`asendcmd=c='0.256 ${command}',dialoguenhance@d=original=0:enhance=1`),
      await render("dialoguenhance@d=original=0:enhance=1")
    );
  });
}

it("keeps original and enhance actions distinct in a filter graph", async () => {
  assert.deepEqual(
    await render("asendcmd=c='0 dialoguenhance@d original 0;0 dialoguenhance@d enhance 2',dialoguenhance@d=original=1:enhance=0", true),
    await render("dialoguenhance@d=original=0:enhance=2", true)
  );
});
