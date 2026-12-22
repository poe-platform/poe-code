import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { histeq } from "./histeq.js";

// Complete FFmpeg 7.0.2 recordings, independently checked twice on two-frame inputs.
const recordings: { case: { name: string; files: { "/in": string }; args: string[]; limits: Partial<FfmpegLimits> }; expectedHex: string }[] =
  JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/histeq-antibanding.json.gz", import.meta.url))).toString());

const first = recordings[0]!;
const cases = [
  ...recordings,
  ...recordings.filter((_, index) => index % 4 === 0).map(({ case: input }) => ({
    case: { ...input, name: `${input.name.split("/")[0]}/null`, args: input.args.map((arg, index) => input.args[index - 1] === "-vf" ? "null" : arg) },
    expectedHex: input.files["/in"]
  })),
  { ...first, case: { ...first.case, name: "histeq in a complex graph", args: first.case.args.map(arg => arg === "-vf" ? "-filter_complex" : arg) } }
];

for (const { case: input, expectedHex } of cases) test(input.name, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const bytes = Buffer.from(input.files["/in"], "hex");
  await writeFuseFile(fs, "/in", bytes);
  let stderr = "", reserved = 0;
  const result = await createFfmpegCommand({ limits: input.limits }).execute({
    command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(data) { stderr += new TextDecoder().decode(data); } },
    memoryBudget: { reserve(size) { reserved += size; return () => { reserved -= size; }; } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expectedHex);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
  assert.equal(reserved, 0);
});

const frame: MediaVideoFrame = {
  width: 128, height: 128, data: new Uint8Array(128 * 128 * 4).fill(128),
  ptsSeconds: 0, durationSeconds: 1, keyframe: true
};

for (const limits of [{ maxMemoryBytes: 1023 }, { maxMemoryBytes: frame.data.byteLength },
  { maxPixelsPerFrame: 100 }, { maxFrames: 0 }]) {
  test(`bounds histeq ${JSON.stringify(limits)}`, async () => {
    await assert.rejects(histeq([frame], "antibanding=strong", new MediaBudgetTracker(limits)),
      { limitName: Object.keys(limits)[0] });
  });
}

for (const checkpoint of [4, 8]) test(`checks cancellation during histogram/equalization work (${checkpoint})`, async () => {
  const controller = new AbortController();
  const reason = new Error("cancel histeq");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === checkpoint) controller.abort(reason); };
  await assert.rejects(histeq([frame], "antibanding=weak", budget, controller.signal), error => error === reason);
  assert.ok(frame.data.every(value => value === 128));
});

for (const argument of ["strength=-1", "intensity=2", "antibanding=3", "antibanding=bad", "unknown=1"]) {
  test(`rejects invalid histeq ${argument}`, async () => {
    await assert.rejects(histeq([frame], argument, new MediaBudgetTracker()));
  });
}

test("keeps black black and bounds the white end of the lookup table", async () => {
  const data = Uint8Array.of(0, 0, 0, 255, 255, 255, 255, 255);
  const [result] = await histeq([{ ...frame, width: 2, height: 1, data }], "0:0:strong", new MediaBudgetTracker());
  // The first deterministic draw selects 255 from the white endpoint's [254, 255] range.
  assert.deepEqual(result!.data, Uint8Array.of(0, 0, 0, 0, 255, 255, 255, 255));
});

test("propagates the execution budget failure during pixel work", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("execution budget exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 8) throw reason; };
  await assert.rejects(histeq([frame], "antibanding=strong", budget), error => error === reason);
});
