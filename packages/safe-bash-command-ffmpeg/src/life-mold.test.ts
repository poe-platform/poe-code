import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { renderLife } from "./life.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 RGB24 recordings: red mold at speeds 1/64 and black mold at 64,
// on 16x8, 24x12 and 32x16 seeded grids. Hash the entire four-frame output.
const fixtures = JSON.parse(readFileSync(new URL("./life-mold-cases.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; sha256: string;
}[];

for (const fixture of fixtures) {
  it(`life mold matches FFmpeg 7.0.2: ${fixture.name}`, async () => {
    const files = new Map<string, Uint8Array>();
    let errors = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, errors);
    assert.equal(createHash("sha256").update(files.get("/out")!).digest("hex"), fixture.sha256);
  });
}

it("life mold rounds nonblack death colors, saturates and never underflows", () => {
  // A full 2x2 grid dies from overcrowding and never revives.
  const steps = renderLife(2, 2, 258, 1, {
    ratio: "1", seed: "42", mold: "64", life_color: "0x123456@0",
    death_color: "0x1153c9", mold_color: "0xdc054f"
  }, new MediaBudgetTracker());
  let result = steps.next();
  while (!result.done) result = steps.next();
  const frames = result.value;
  for (const [frame, color] of [
    [0, [18, 52, 86, 255]],
    [1, [68, 64, 171, 255]],
    [2, [119, 44, 141, 255]],
    [3, [170, 25, 110, 255]],
    [4, [220, 5, 80, 255]],
    [255, [220, 5, 80, 255]],
    [257, [220, 5, 80, 255]]
  ] as const) {
    assert.deepEqual([...frames[frame]!.data], [...color, ...color, ...color, ...color], `frame ${frame}`);
  }
});

it("life ignores mold color when mold is disabled", () => {
  const steps = renderLife(2, 2, 1, 1, { ratio: "0", seed: "42", mold_color: "red" }, new MediaBudgetTracker());
  let result = steps.next();
  while (!result.done) result = steps.next();
  assert.deepEqual([...result.value[0]!.data], [0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
});

for (const mold of ["-1", "256", "NaN", "invalid"]) {
  it(`life rejects invalid mold speed ${mold}`, () => {
    const steps = renderLife(2, 2, 1, 1, { mold }, new MediaBudgetTracker());
    assert.throws(() => { while (!steps.next().done) { /* consume pixel batches */ } }, /mold/);
  });
}

it("life mold resets decaying cells when a file-pattern oscillator revives them", () => {
  const steps = renderLife(5, 5, 3, 1, { mold: "64", mold_color: "red" },
    new MediaBudgetTracker(), new TextEncoder().encode("XXX\n"));
  let result = steps.next();
  while (!result.done) result = steps.next();
  // The left end of the centered horizontal blinker dies, then is reborn.
  const pixel = (2 * 5 + 1) * 4;
  assert.deepEqual(result.value.map(frame => [...frame.data.subarray(pixel, pixel + 4)]), [
    [255, 255, 255, 255], [64, 0, 0, 255], [255, 255, 255, 255]
  ]);
});
