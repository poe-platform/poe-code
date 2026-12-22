import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Both FFmpeg 7.0.2 recordings agree on these byte lengths, hashes and packet fields.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/bwdif-fields.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; format: string;
  width: number; height: number; field: string; op: string;
  expectedTags: string[]; expectedPackets: number[][]; timebase: string;
  outputSHA256: string; bytes: number;
}[];

const progressive = cases[0]!;
cases.push({ ...progressive, name: "bwdif/default/unmarked/rawvideo",
  args: progressive.args.map(argument => argument.startsWith("setfield=") ? "bwdif,showinfo" : argument) });

for (const test of cases) {
  it(`matches recorded ${test.name}`, async () => {
    const input = Buffer.from(test.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: test.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.deepEqual(volume.readFileSync("/in"), input);
    assert.equal(output.length, test.bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), test.outputSHA256);
    const frames = stderr.split("\n").filter(line => line.includes(" i:"));
    assert.deepEqual(frames.map(line => line.split(" i:")[1]!.split(" ")[0]), test.expectedTags);
    assert.ok(stderr.includes(`config in time_base: ${test.timebase}, frame_rate: 8/1`), stderr);
    if (test.format === "framecrc") {
      assert.ok(output.toString().includes(`#tb 0: ${test.timebase}`));
      const packets = output.toString().trim().split("\n").filter(line => !line.startsWith("#"));
      assert.deepEqual(packets.map(line => line.split(",").map(value => Number(value.trim()))), test.expectedPackets);
    } else if (test.field === "prog" && test.op !== "all") {
      assert.deepEqual(output, input);
    } else {
      const size = test.width * test.height;
      for (let n = 0; n < test.expectedTags.length; n++) {
        const field = (n + (test.field === "bff" ? 1 : 0)) % 2;
        const offset = Math.floor(n / 2) * size + field * test.width;
        const row = input.subarray(offset, offset + test.width);
        for (let y = 0; y < test.height; y++) {
          assert.deepEqual(output.subarray(n * size + y * test.width, n * size + (y + 1) * test.width), row);
        }
      }
    }
  });
}

it("bounds doubled field output before replacing the destination", async () => {
  const input = Buffer.from(progressive.inputHex, "hex");
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: input.length } }), {
    command: "ffmpeg", args: ["-y", ...progressive.args.map(argument => argument === "info" ? "error"
      : argument.startsWith("setfield=") ? "bwdif" : argument)],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});
