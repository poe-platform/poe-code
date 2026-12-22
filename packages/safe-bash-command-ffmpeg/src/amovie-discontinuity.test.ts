import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { allMediaAsts, createMediaAstRegistry, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { openAmovie } from "./amovie.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

const fixtures = JSON.parse(readFileSync(new URL("./amovie-discontinuity-fixtures.json", import.meta.url), "utf8")) as {
  case: { name: string; args: string[]; inputHex: string; files: Record<string, string> };
  reference: { hex: string };
}[];

for (const { case: sample, reference } of fixtures) {
  it(`amovie discontinuity matches recorded FFmpeg 7.0.2: ${sample.name}`, async () => {
    const files = new Map(Object.entries({ "/in": sample.inputHex, ...sample.files })
      .map(([path, hex]) => [path, Buffer.from(hex, "hex") as Uint8Array]));
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.from(files.get("/out")!).toString("hex"), reference.hex);
  });
}

for (const [threshold, expected] of [
  ["64ms", [0, 512, 512, 1024]],
  ["0.063s", [0, 0, 0, 0]],
  ["1000us", [0, 0, 0, 0]]
] as const) {
  it(`amovie retains durations and applies the strict ${threshold} threshold across loops`, async () => {
    const bytes = Buffer.from(fixtures[2]!.case.files["/clip.wav"]!, "hex");
    const track = await openAmovie(`filename=/clip.wav:loop=2:discontinuity=${threshold}`,
      createMediaAstRegistry(allMediaAsts()), async () => bytes, new MediaBudgetTracker());
    assert.deepEqual(track.samples.map(packet => packet.pts), expected);
    assert.deepEqual(track.samples.map(packet => packet.duration), [512, 128, 512, 128]);
  });
}

for (const threshold of ["-1", "no", "", "Infinity"]) {
  it(`amovie rejects invalid discontinuity ${JSON.stringify(threshold)} before opening its source`, async () => {
    await assert.rejects(openAmovie(`filename=/clip.wav:discontinuity=${threshold}`,
      createMediaAstRegistry(allMediaAsts()), async () => { assert.fail("source must not open"); },
      new MediaBudgetTracker()), /invalid discontinuity/);
  });
}

for (const limits of [{ maxFrames: 2 }, { maxMemoryBytes: 1 }]) {
  it(`looped discontinuity correction enforces ${Object.keys(limits)[0]}`, async () => {
    await assert.rejects(openAmovie("filename=/clip.wav:loop=2:discontinuity=1ms",
      createMediaAstRegistry(allMediaAsts()), async () => Buffer.from(fixtures[2]!.case.files["/clip.wav"]!, "hex"),
      new MediaBudgetTracker(limits)), /maxFrames|maxMemoryBytes/);
  });
}

it("looped discontinuity correction honors cancellation after opening the source", async () => {
  const controller = new AbortController();
  await assert.rejects(openAmovie("filename=/clip.wav:loop=2:discontinuity=1ms",
    createMediaAstRegistry(allMediaAsts()), async () => {
      controller.abort();
      return Buffer.from(fixtures[2]!.case.files["/clip.wav"]!, "hex");
    }, new MediaBudgetTracker(), controller.signal), { name: "AbortError" });
});
