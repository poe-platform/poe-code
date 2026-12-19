import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 (@ffmpeg/core 0.12.10) audio-only results, also
// qualified against FFmpeg n7.0.2 avf_aphasemeter.c. Five 128-sample stereo
// segments at 8000 Hz produce phase 1, -1, .8, -.8 and 0.
const input = Buffer.alloc(640 * 4);
for (let i = 0; i < 640; i++) {
  input.writeInt16LE(3000, i * 4);
  input.writeInt16LE([3000, -3000, 1500, -1500, 0][Math.floor(i / 128)]!, i * 4 + 2);
}
const phases = ["1.000000", "-1.000000", "0.800000", "-0.800000", "0.000000"];
const prefix = "lavfi.aphasemeter.";
const transitions: Record<number, string[]> = {
  0: ["mono_start=0"],
  2: ["mono_end=0.016", "mono_duration=0.016", "out_phase_start=0.016"],
  4: ["out_phase_end=0.032", "out_phase_duration=0.016"]
};

function metadata(events: Record<number, readonly string[]> = {}, frames = 10) {
  return Array.from({ length: frames }, (_, frame) => {
    const pts = frame * 64;
    return `frame:${frame}    pts:${String(pts).padEnd(7)} pts_time:${pts / 8000}\n`
      + [`phase=${phases[Math.floor(frame / 2)]}`, ...(events[frame] ?? [])]
        .map(tag => `${prefix}${tag}\n`).join("");
  }).join("");
}

async function run(options: string, bytes = input, level = "info") {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", bytes);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", level, "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", `asetnsamples=n=64:p=0,aphasemeter=video=0${options},ametadata=print:file=/meta`,
        "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), bytes);
    return { metadata: new TextDecoder().decode(await readFuseFile(fs, "/meta")),
      logs: stderr.split("\n").filter(line => line.includes("mono_") || line.includes("out_phase_"))
        .map(line => line.slice(line.indexOf("] ") + 2)) };
  } finally { await fs.destroy(); }
}

test("bundled aphasemeter preserves phase and PCM with detection disabled or below minimum duration", async () => {
  for (const options of ["", ":phasing=0", ":phasing=false:duration=0:tolerance=1:angle=90",
    ":phasing=1", ":phasing=1:duration=0.024"]) {
    const result = await run(options);
    assert.equal(result.metadata, metadata(), options);
    assert.deepEqual(result.logs, [], options);
  }
});

test("bundled aphasemeter places interval metadata in frame order and logs each transition", async () => {
  const result = await run(":phasing=1:duration=0.008");
  assert.equal(result.metadata, metadata(transitions));
  assert.deepEqual(result.logs, [
    "mono_start: 0",
    "mono_end: 0.016 | mono_duration: 0.016",
    "out_phase_start: 0.016",
    "out_phase_end: 0.032 | out_phase_duration: 0.016"
  ]);
  const delayed = await run(":phasing=true:d=0.016");
  assert.equal(delayed.metadata, metadata({
    1: ["mono_start=0"],
    2: ["mono_end=0.016", "mono_duration=0.016"],
    3: ["out_phase_start=0.016"],
    4: transitions[4]!
  }));
  assert.deepEqual(delayed.logs, result.logs);
});

test("bundled aphasemeter supports paired tolerance and angle controls and their aliases", async () => {
  const tolerant = { ...transitions,
    4: ["mono_start=0.032", ...transitions[4]!],
    6: ["mono_end=0.048", "mono_duration=0.016"] };
  const angled = { ...transitions,
    6: ["out_phase_start=0.048"],
    8: ["out_phase_end=0.064", "out_phase_duration=0.016"] };
  for (const [options, events] of [
    ["tolerance=.25", tolerant], ["t=.25", tolerant],
    ["angle=120", angled], ["a=120", angled],
    ["t=.25:a=120", { ...tolerant, 6: [...tolerant[6], ...angled[6]], 8: angled[8] }]
  ] as const) {
    const result = await run(`:phasing=1:duration=0.008:${options}`);
    assert.equal(result.metadata, metadata(events), options);
  }
});

test("bundled aphasemeter logs open intervals at EOF without adding an artificial metadata frame", async () => {
  for (const [frames, logs] of [
    [2, ["mono_start: 0", "mono_end: 0.016 | mono_duration: 0.016"]],
    [4, ["mono_start: 0", "mono_end: 0.016 | mono_duration: 0.016", "out_phase_start: 0.016",
      "out_phase_end: 0.032 | out_phase_duration: 0.016"]]
  ] as const) {
    const result = await run(":phasing=1:duration=0.008", input.subarray(0, frames * 64 * 4));
    assert.equal(result.metadata, metadata(transitions, frames));
    assert.deepEqual(result.logs, logs);
  }
  const quiet = await run(":phasing=1:duration=0.008", input, "error");
  assert.equal(quiet.metadata, metadata(transitions));
  assert.deepEqual(quiet.logs, []);
});
