import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { cutSubAudio } from "./audio-asubcut.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// First 16 stereo frames of recorded @ffmpeg/core 0.12.10 PCM16 controls at 96 kHz.
const input = Buffer.from("6810204e1d39f347695aa4563a6e213af57041571b62132d5e44f44d2a1dbc229ff3f03a4dcf2a1bd2b6ae209faead1433b85b03ced1a60cc5f6b4e75b20ac00", "hex");
const recorded = {
  "cutoff=50+50": "1110824c423742438a55c44e4e656c2f9a63c349aa50211dd92fcc3b0f07a20ea4dd54250ebb3c0489a50209eba06afcf9ad20eb43ca9ff48ef073d0d2196dea",
  "cutoff=100": "1110824c423742438a55c44e4e656c2f9a63c349aa50211dd92fcc3b0f07a20ea4dd54250ebb3c0489a50209eba06afcf9ad20eb43ca9ff48ef073d0d2196dea",
  "cutoff=default": "5610cc4dbd38ff466c590855676cec37366e73547d5ebb2912401c4a7a186f1ee2ee4436d7ca2716e3b2701b59ab3c0f95b5d6fdb1cf1607e5f437e2651e4efb",
  "order=2+3": "5f10f64dec387747e959d3554d6d0239906fd45544605f2b2e42fe4bc61a8a2034f18d3804cd9918ccb4fe1deeace211d6b68400b2d0c809c7f5dee4511fe4fd",
  "order=5": "5f10f64dec387747e959d3554d6d0239906fd45544605f2b2e42fe4bc61a8a2034f18d3804cd9918ccb4fe1deeace211d6b68400b2d0c809c7f5dee4511fe4fd",
  "level=1/2": "2b08e6265e1c8023b62c842a3436f61b1b37392a3f2fdd1409200e253d0c380f71f7221b6be5130b71d9b80dadd59e07cadaebfed8e78b0373fa1bf1320fa7fd",
  "level=.5": "2b08e6265e1c8023b62c842a3436f61b1b37392a3f2fdd1409200e253d0c380f71f7221b6be5130b71d9b80dadd59e07cadaebfed8e78b0373fa1bf1320fa7fd",
  "level=max": "5610cc4dbd38ff466c590855676cec37366e73547d5ebb2912401c4a7a186f1ee2ee4436d7ca2716e3b2701b59ab3c0f95b5d6fdb1cf1607e5f437e2651e4efb"
};

for (const [option, expected] of Object.entries(recorded)) {
  it(`matches recorded PCM for asubcut=${option}`, async () => {
    const { result, volume, stderr } = await run(option);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expected);
  });
}

const channels = [Float64Array.from({ length: 16 }, (_, i) => input.readInt16LE(i * 4) / 32768)];
for (const [expression, literal] of [
  ["cutoff=min", "cutoff=2"], ["cutoff=max", "cutoff=200"],
  ["order=min", "order=3"], ["order=max", "order=20"], ["order=default", "order=10"],
  ["level=min", "level=0"], ["level=default", "level=1"], ["level=none", "level=0"],
  ["cutoff=100:cutoff=default", "cutoff=20"],
  ["order=3:order=default", "order=10"], ["level=0:level=default", "level=1"],
  ["50+50:2+3:1/2", "100:5:0.5"],
  ["order=4+1/2", "order=4"], ["order=5+1/2", "order=6"],
  ["cutoff=PI*10", `cutoff=${Math.PI * 10}`], ["cutoff=sqrt(10000)", "cutoff=100"]
]) {
  it(`evaluates ${expression} as ${literal}`, async () => {
    const actual = await cutSubAudio(channels, 96000, `asubcut=${expression}`, "pcm_s16le", new MediaBudgetTracker());
    const expected = await cutSubAudio(channels, 96000, `asubcut=${literal}`, "pcm_s16le", new MediaBudgetTracker());
    assert.deepEqual(actual, expected);
  });
}

for (const option of ["level=", "cutoff=50+", "cutoff=unknown", "cutoff=min-1", "cutoff=max+1",
  "order=min-0.1", "order=max+0.1", "level=min-0.1", "level=max+0.1", "level=1/0", "level=0/0"]) {
  it(`preserves the destination on invalid ${option}`, async () => {
    const { result, volume } = await run(option);
    assert.notEqual(result.exitCode, 0);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  });
}

it("checks CPU admission while evaluating a long option expression", async (t) => {
  const budget = new MediaBudgetTracker();
  const check = t.mock.method(budget, "checkCpu", () => { throw new Error("CPU limit"); });
  await assert.rejects(cutSubAudio(channels, 96000,
    `asubcut=cutoff=20${"+0".repeat(4096)}`, "pcm_s16le", budget), /CPU limit/);
  assert.equal(check.mock.callCount(), 1);
});

it("bounds expression memory before evaluation", async () => {
  await assert.rejects(cutSubAudio(channels, 96000,
    `asubcut=cutoff=20${"+0".repeat(4096)}`, "pcm_s16le",
    new MediaBudgetTracker({ maxMemoryBytes: 256 })), /maxMemoryBytes/);
});

it("honors cancellation during option expression evaluation", async () => {
  const controller = new AbortController();
  const pending = cutSubAudio(channels, 96000,
    `asubcut=cutoff=20${"+0".repeat(4096)}`, "pcm_s16le", new MediaBudgetTracker(), controller.signal);
  controller.abort(new Error("cancel expression"));
  await assert.rejects(pending, /cancel expression/);
});

async function run(option: string) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", "96000", "-ac", "2", "-i", "/in",
      "-af", `asubcut=${option}`, "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, volume, stderr };
}
