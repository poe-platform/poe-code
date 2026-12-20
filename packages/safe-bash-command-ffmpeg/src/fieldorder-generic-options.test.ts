import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(filter: string, input: Buffer, pixelFormat = "gray", format = "rawvideo") {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
    maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
  } }), {
    args: ["-hide_banner", "-nostats", "-v", "info", "-y", "-f", "rawvideo", "-pix_fmt", pixelFormat,
      "-s", "2x4", "-r", "5", "-i", "/in", "-vf", `swaprect=0:0:0:0:0:0,${filter}`,
      "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded writable-frame results from FFmpeg; two 2x4 frames retain native samples.
const fixtures = [
  { pixelFormat: "gray", input: "1320303d4d5a6a77424f5f6c7c8999a6", outputs: [
    "303d4d5a6a774d5a5f6c7c8999a67c89", "303d1320303d4d5a5f6c424f5f6c7c89"
  ] },
  { pixelFormat: "yuv444p10le", input:
    "e903000024003b005f0076009a00b10072008900ad00c400e800ff0023013a01fb00120136014d0171018801ac01c301" +
    "5a0071009500ac00d000e7000b012201e300fa001e013501590170019401ab016c018301a701be01e201f9011d023402",
  outputs: [
    "24003b005f0076009a00b1005f007600ad00c400e800ff0023013a01e800ff0036014d0171018801ac01c30171018801" +
    "9500ac00d000e7000b012201d000e7001e013501590170019401ab0159017001a701be01e201f9011d023402e201f901",
    "24003b00e903000024003b005f007600ad00c40072008900ad00c400e800ff0036014d01fb00120136014d0171018801" +
    "9500ac005a0071009500ac00d000e7001e013501e300fa001e01350159017001a701be016c018301a701be01e201f901"
  ] }
];

for (const { pixelFormat, input, outputs } of fixtures) for (const [index, target] of ["tff", "bff"].entries()) {
  for (const option of ["threads=1", "thread_type=slice", "extra_hw_frames=1"]) {
    for (const format of ["rawvideo", "framecrc"]) {
      it(`fieldorder ${target}:${option} preserves ${pixelFormat} ${format}`, async () => {
        const result = await run(`setfield=${target === "tff" ? "bff" : "tff"},fieldorder=${target}:${option}`,
          Buffer.from(input, "hex"), pixelFormat, format);
        assert.equal(result.exitCode, 0, result.stderr);
        const expected = Buffer.from(outputs[index]!, "hex");
        if (format === "rawvideo") assert.deepEqual(result.output, expected);
        else {
          const lines = result.output.toString().split("\n");
          assert.ok(lines.includes("#tb 0: 1/5"));
          const size = expected.length / 2;
          assert.deepEqual(lines.filter(line => line && !line.startsWith("#"))
            .map(line => line.split(",").map(value => value.trim())), [0, 1].map(frame => {
              let sum = 0, weighted = 0;
              for (const value of expected.subarray(frame * size, (frame + 1) * size)) {
                sum = (sum + value) % 65521; weighted = (weighted + sum) % 65521;
              }
              return ["0", String(frame), String(frame), "1", String(size),
                `0x${(weighted * 65536 + sum).toString(16).padStart(8, "0")}`];
            }));
        }
      });
    }
  }
}

for (const options of [
  "threads=1", "order=tff:threads=1:thread_type=slice:extra_hw_frames=1",
  "ORDER=tff:threads=1",
  "threads=0:thread_type=none:extra_hw_frames=-1", "threads=max:thread_type=all:extra_hw_frames=max",
  "tff:threads=default+1:thread_type=+slice-slice:extra_hw_frames=min+1",
  "tff:threads=1.5:extra_hw_frames=0.5", "tff:thread_type=4294967295", "tff:threads=1:"
]) {
  it(`fieldorder accepts generic option syntax ${options}`, async () => {
    const result = await run(`setfield=bff,fieldorder=${options}`, Buffer.from(fixtures[0]!.input, "hex"));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), fixtures[0]!.outputs[0]);
  });
}

for (const options of [
  "tff:threads=-1", "tff:threads=2147483648", "tff:threads=", "tff:threads=bogus",
  "tff:threads=-1:threads=1", "tff:thread_type=bogus", "tff:thread_type=0.5",
  "tff:thread_type=4294967296", "tff:thread_type=slice+", "tff:extra_hw_frames=-2",
  "tff:extra_hw_frames=2147483648", "tff:extra_hw_frames=", "tff:threads=1:unknown=1",
  "tff:threads=1:bff", "tff::threads=1", "order=2:threads=1", "order=bad:threads=1"
]) {
  it(`fieldorder rejects ${options} without replacing output`, async () => {
    const result = await run(`setfield=bff,fieldorder=${options}`, Buffer.from(fixtures[0]!.input, "hex"));
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("fieldorder:"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}
