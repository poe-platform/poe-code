import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { optionalFields } from "./optional-fields.js";
import fixture from "./fixtures/optional-field-order.json" with { type: "json" };

// FFprobe 7.0.2 (libav.js 6.0.7.0.2): the missing declared count precedes the measured count.
for (const [writer, expected] of [
  ["csv", Buffer.from(fixture.referenceHex, "hex").toString()],
  ["compact", "stream|index=0|sample_rate=8000|nb_frames=N/A|nb_read_frames=1\n"],
  ["default", "[STREAM]\nindex=0\nsample_rate=8000\nnb_frames=N/A\nnb_read_frames=1\n[/STREAM]\n"]
] as const) for (const fields of ["sample_rate,nb_frames,nb_read_frames,index", "nb_read_frames,index,nb_frames,sample_rate"]) {
  it(`keeps optional columns in schema order: ${writer}, ${fields}`, async () => {
    const bytes = Buffer.from(fixture.inputHex, "hex");
    const args = ["-v", "error", "-count_frames", "-show_optional_fields", "auto",
      "-show_entries", `stream=${fields}`, "-of", writer, "/in.wav"];
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    let output = "", error = "";
    const result = await createFfprobeCommand({ limits: fixture.limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
    });
    expect(error).toBe("");
    expect(result.exitCode).toBe(0);
    expect.soft(output).toBe(expected);
    expect(evalSyncFfprobe(bytes, args, () => bytes)).toBe(expected);
  });
}

it("orders missing stream metadata around present fields without changing nested tags", () => {
  const tags = { nb_frames: "tag", title: "title" };
  const row = optionalFields({ tags, nb_read_packets: "2", sample_rate: "8000", codec_type: "audio",
    channels: 1, index: 0, codec_long_name: "PCM", bits_per_sample: 16, r_frame_rate: "0/0" },
  "stream", "auto", "csv");
  expect(Object.keys(row)).toEqual([
    "index", "codec_long_name", "profile", "codec_type", "sample_rate", "channels", "channel_layout",
    "bits_per_sample", "id", "r_frame_rate", "start_pts", "start_time", "duration_ts", "duration",
    "bit_rate", "max_bit_rate", "bits_per_raw_sample", "nb_frames", "nb_read_frames", "nb_read_packets", "tags"
  ]);
  expect(row.tags).toBe(tags);
  expect(row.nb_read_packets).toBe("2");
});

it("keeps missing format fields before size, bitrate and probe score", () => {
  const row = optionalFields({ probe_score: 99, bit_rate: "128000", size: "1068", filename: "/in.wav" },
    "format", "auto", "default");
  expect(Object.entries(row)).toEqual([
    ["filename", "/in.wav"], ["start_time", "N/A"], ["duration", "N/A"],
    ["size", "1068"], ["bit_rate", "128000"], ["probe_score", 99]
  ]);
});
