import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseMp4 } from "@poe-code/mp4-ast";
import { filterBitstream } from "./bitstream.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const gray = readFileSync(new URL("./fixtures/gray-encode.mp4", import.meta.url));
const track = parseMp4(new Uint8Array(gray)).tracks[0]!;

// Recorded FFmpeg 5.1.4 packet selections; explicit drop wins in either order.
for (const [options, retained] of [
  ["dropamount=2", [1]],
  ["dropamount=3", [1]],
  ["dropamount=20", [1]],
  ["dropamount=2147483647", [1]],
  ["dropamount=2:drop=0", [0, 1]],
  ["drop=0:dropamount=3", [0, 1]],
  ["dropamount=0:drop=0", [0, 1]],
  ["dropamount=20:drop='eq(n,1)'", [0]],
  ["dropamount=3:drop=-2", [1]]
] as const) {
  it(`selects noise ${options} in sync and async commands`, async () => {
    for (const sync of [true, false]) {
      const volume = Volume.fromJSON({ "/in.mp4": gray });
      const args = ["-y", "-v", "error", "-i", "/in.mp4", "-c", "copy", "-bsf:v", `noise=${options}`, "/out.mp4"];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
          (path, data) => { volume.writeFileSync(path, data); return true; }), "");
      } else {
        const result = await run(volume, args);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
      }
      const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks[0]!.samples;
      assert.deepEqual(output.map(sample => Array.from(sample.data)), retained.map(n => Array.from(track.samples[n]!.data)));
    }
  });
}

it("keeps independent interval state per track and filter without copying retained packets", () => {
  const samples = Array.from({ length: 8 }, (_, n) => ({ ...track.samples[0]!, data: new Uint8Array([65 + n]), size: 1 }));
  const video = { ...track, samples };
  const audio = { ...video, type: "audio" as const };
  const tracks = [video, { ...video, id: 2 }, audio];
  const before = structuredClone(tracks);
  const output = filterBitstream(tracks, "noise=dropamount=5", new MediaBudgetTracker());
  for (const filtered of output.slice(0, 2)) {
    assert.deepEqual(filtered.samples, [1, 2, 3, 5, 6, 7].map(n => samples[n]));
    for (const sample of filtered.samples) assert.ok(samples.includes(sample));
  }
  assert.equal(output[2], audio);
  const chained = filterBitstream([video], "noise=dropamount=2,noise=dropamount=2", new MediaBudgetTracker());
  assert.deepEqual(chained[0]!.samples, [samples[3], samples[7]]);
  const audioOutput = filterBitstream(tracks, "noise=dropamount=2", new MediaBudgetTracker(), "audio");
  assert.equal(audioOutput[0], video);
  assert.deepEqual(audioOutput[2]!.samples, [1, 3, 5, 7].map(n => samples[n]));
  assert.deepEqual(tracks, before);
});

for (const options of ["dropamount=2:drop=0", "drop=0:dropamount=2"]) {
  it(`warns once for ${options} and defers sync execution before writing`, async () => {
    const volume = Volume.fromJSON({ "/in.mp4": gray });
    const args = ["-y", "-v", "warning", "-i", "/in.mp4", "-c", "copy", "-bsf:v", `noise=${options}`, "/out.mp4"];
    let writes = 0;
    assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
      () => { writes++; return true; }), undefined);
    assert.equal(writes, 0);
    const result = await run(volume, args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "Both drop '0' and dropamount=2 set. Ignoring dropamount.\n");
    assert.deepEqual(parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks[0]!.samples.map(sample => Array.from(sample.data)),
      track.samples.map(sample => Array.from(sample.data)));
  });
}

for (const options of ["dropamount=", "dropamount=0", "dropamount=-1", "dropamount=2.5", "dropamount=2147483648", "dropamount=NaN",
  "dropamount=2:unknown=0", "dropamount=2:drop=", "drop=0:dropamount=-1", "dropamount=2:"]) {
  it(`rejects invalid noise ${options} without writing output`, async () => {
    const volume = Volume.fromJSON({ "/in.mp4": gray, "/out.mp4": "existing" });
    const args = ["-y", "-i", "/in.mp4", "-c", "copy", "-bsf:v", `noise=${options}`, "/out.mp4"];
    let writes = 0;
    assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
      () => { writes++; return true; }), undefined);
    assert.equal(writes, 0);
    const result = await run(volume, args);
    assert.notEqual(result.exitCode, 0);
    assert.equal(volume.readFileSync("/out.mp4", "utf8"), "existing");
  });
}

it("checks CPU while selecting and accumulating interval packet state", () => {
  for (const stopAt of [1, 4]) {
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stopAt) throw new Error("CPU budget exhausted"); };
    const samples = [track.samples[0]!, { ...track.samples[1]!, data: new Uint8Array(8192) }];
    assert.throws(() => filterBitstream([{ ...track, samples }], "noise=dropamount=2", budget), /CPU budget exhausted/);
  }
});

async function run(volume: Volume, args: string[]) {
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr };
}
