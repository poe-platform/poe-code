import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { allMediaAsts, createMediaAstRegistry, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { openAmovie } from "./amovie.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

const fixtures = JSON.parse(readFileSync(new URL("./amovie-loop-fixtures.json", import.meta.url), "utf8")) as {
  case: { name: string; args: string[]; inputHex: string; files: Record<string, string> };
  reference: { hex: string };
}[];

for (const { case: sample, reference } of fixtures) {
  it(`amovie loop matches recorded FFmpeg 7.0.2: ${sample.name}`, async () => {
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

it("amovie bounds repeated packets, duration and retained PCM", async () => {
  const bytes = Buffer.from(fixtures[0]!.case.files["/clip.wav"]!, "hex");
  const registry = createMediaAstRegistry(allMediaAsts());
  const single = await openAmovie("/clip.wav", registry, async () => bytes, new MediaBudgetTracker());
  for (const limits of [
    { maxSamplesPerTrack: single.samples.length },
    { maxFrames: single.samples.length },
    { maxDurationSeconds: single.duration / single.timescale },
    { maxMemoryBytes: single.decodedAudio!.channelData[0]!.byteLength * 2 }
  ]) {
    await assert.rejects(openAmovie("/clip.wav:loop=2", registry, async () => bytes,
      new MediaBudgetTracker(limits)), /Resource limit exceeded/);
  }
  const repeated = await openAmovie("/clip.wav:loop=2", registry, async () => bytes, new MediaBudgetTracker());
  assert.deepEqual(repeated.samples.map(packet => packet.pts),
    [...single.samples, ...single.samples].map(packet => packet.pts));
  assert.equal(repeated.decodedAudio!.channelData[0]!.length, single.decodedAudio!.channelData[0]!.length * 2);
});

it("amovie observes cancellation between finite passes", async () => {
  const bytes = Buffer.from(fixtures[0]!.case.files["/clip.wav"]!, "hex");
  const controller = new AbortController();
  let passes = 0;
  registerYieldCheckpoint(controller.signal, () => {
    if (++passes === 2) controller.abort(new Error("cancel repeated source"));
  });
  await assert.rejects(openAmovie("/clip.wav:loop=2", createMediaAstRegistry(allMediaAsts()),
    async () => bytes, new MediaBudgetTracker(), controller.signal), /cancel repeated source/);
  assert.equal(passes, 2);
});
