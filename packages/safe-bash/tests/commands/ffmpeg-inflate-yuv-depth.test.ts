import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// Recorded FFmpeg 5.1.4 (@ffmpeg/core 0.12.10) outputs for 4x4 YUV444.
// Each plane uses its own sample-unit threshold: Y=11, U=13, V=17.
const samples = [
  {
    format: "yuv444p10le",
    input: [
      "290055008f00d7002d019101030283021103ad0357000f01d501a9028b037b00",
      "790185029f03c700fd0141039300f3016103dd006702ff03a50159031b01eb02",
      "c900b502af00b702cd00f10223016303b1010d007702ef0075030902ab005b03"
    ].join(""),
    planes: [
      "340060009a00e20038019101030283021103ad0362001a01e001a9028b038600",
      "860185029f03d4000a024103a00000026103ea006702ff03b20159032801eb02",
      "da00b502c000b702de00f10234016303c2011e007702000175030902bc005b03"
    ]
  },
  {
    format: "yuv444p16le",
    input: [
      "290055008f00d7002d019101030283021103ad0357040f05d505a9068b077b08",
      "7909850a9f0bc70cfd0d410f9310f3116113dd146716ff17a519591b1b1deb1e",
      "c920b522af24b726cd28f12a232d632fb1310d347736ef38753b093eab405b43"
    ].join(""),
    planes: [
      "340060009a00e20038019c010e0283021c03b80362040f05d505a9068b077b08",
      "8609920aac0bd40c0a0e4e0fa010f3116e13ea147416ff17a519591b1b1deb1e",
      "da20c622c024c826de28022b342d632fc2311e348836ef38753b093eab405b43"
    ]
  }
];

for (const { format, input, planes } of samples) {
  const bytes = Buffer.from(input, "hex");
  const outputs: Record<string, Buffer> = {
    null: bytes,
    "inflate=0:0:0:0": bytes,
    "inflate=threshold0=0:threshold1=0:threshold2=0:threshold3=19": bytes
  };
  for (const [plane, filtered] of planes.entries()) {
    const thresholds = [0, 0, 0, 0];
    thresholds[plane] = [11, 13, 17][plane]!;
    const expected = Buffer.from(bytes);
    expected.set(Buffer.from(filtered, "hex"), plane * 32);
    outputs[`inflate=${thresholds.map((value, index) => `threshold${index}=${value}`).join(":")}`] = expected;
  }
  for (const [filter, expected] of Object.entries(outputs)) {
    for (const graph of [false, true]) {
      test(`bundled ffmpeg ${format} ${graph ? "complex" : "simple"} ${filter} retains sample depth and untouched planes`, async t => {
        const fs = await fixture({ "/in": bytes });
        t.after(() => fs.destroy());
        const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "4x4", "-framerate", "1", "-i", "/in",
          ...(graph ? ["-filter_complex", `[0:v]${filter}[out]`, "-map", "[out]"] : ["-vf", filter]),
          "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
        { fs, cwd: "/", commands: [createFfmpegCommand()] });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
      });
    }
  }
}
