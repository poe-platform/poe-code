import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function metadata(input: Buffer, format: string, channels: number, filter: string) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", format, "-ar", "8000", "-ac", String(channels), "-i", "/in",
        "-af", `${filter},ametadata=print:file=/tags`, "-f", format, "/out"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    return new TextDecoder().decode(await readFuseFile(fs, "/tags"));
  } finally {
    await fs.destroy();
  }
}

for (const channels of [1, 2]) {
  test(`bundled astats rounds the 49/128 crossing rate to even for ${channels} channels`, async () => {
    const input = Buffer.alloc(131 * channels * 2);
    for (let i = 0; i < 131; i++) {
      for (let channel = 0; channel < channels; channel++) {
        input.writeInt16LE(i < 83 ? [0, 8192, -4096, 4096, 4096, -8192, 0][(i + channel) % 7]!
          : 1024 * (channel + 1), (i * channels + channel) * 2);
      }
    }
    const mask = "Peak_level+Peak_count+Zero_crossings+Zero_crossings_rate";
    const tags = await metadata(input, "s16le", channels,
      "asetnsamples=n=16:p=0,asetpts=PTS+8000,ametadata=add:key=audit:value=kept," +
      `astats=metadata=1:reset=0:measure_perchannel=${mask}:measure_overall=${mask}`);
    const frames = tags.split("frame:").slice(1);
    assert.equal(frames.length, 9);
    for (const [index, frame] of frames.entries()) {
      assert.equal(frame.split("\n")[0], `${index}    pts:${8000 + index * 16}    pts_time:${1 + index * 0.002}`);
      assert.ok(frame.includes("\naudit=kept\n"));
    }
    // FFmpeg %f uses nearest-even: 49/128 = 0.3828125 -> 0.382812.
    assert.equal(frames[7], "7    pts:8112    pts_time:1.014\naudit=kept\n" +
      Array.from({ length: channels }, (_, i) =>
        `lavfi.astats.${i + 1}.Peak_level=-12.040935\n` +
        `lavfi.astats.${i + 1}.Peak_count=24.000000\n` +
        `lavfi.astats.${i + 1}.Zero_crossings=49.000000\n` +
        `lavfi.astats.${i + 1}.Zero_crossings_rate=0.382812\n`).join("") +
      "lavfi.astats.Overall.Peak_level=-12.040935\nlavfi.astats.Overall.Peak_count=24.000000\n");
  });
}

test("bundled astats rounds signed decimal ties with even and odd retained digits", async () => {
  // Exact binary fractions, followed by their immediate double neighbours.
  // Decimal results are native %f with six places, not JavaScript toFixed.
  const cases = [
    [49 / 128, "0.382812"], [51 / 128, "0.398438"],
    [-49 / 128, "-0.382812"], [-51 / 128, "-0.398438"],
    [49 / 128 - 2 ** -54, "0.382812"], [49 / 128 + 2 ** -54, "0.382813"],
    [-49 / 128 - 2 ** -54, "-0.382813"], [-49 / 128 + 2 ** -54, "-0.382812"]
  ] as const;
  const input = Buffer.alloc(cases.length * 8);
  cases.forEach(([value], i) => input.writeDoubleLE(value, i * 8));
  const tags = await metadata(input, "f64le", 1,
    "asetnsamples=n=1:p=0,astats=metadata=1:reset=1:measure_perchannel=Min_level+Max_level:measure_overall=none");
  assert.equal(tags, cases.map(([, expected], i) =>
    `frame:${i}    pts:${String(i).padEnd(8)}pts_time:${i / 8000}\n` +
    `lavfi.astats.1.Min_level=${expected}\nlavfi.astats.1.Max_level=${expected}\n`).join(""));
});
