import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import recording from "./fixtures/w3fdif-selection.json" with { type: "json" };

// Both FFmpeg 7.0.2 recordings agreed on every output digest and packet.
const cases = recording.cases.flatMap(c => c.field === "prog" && c.op === "all"
  ? [c, { ...c, name: c.name.replace("/prog/", "/unmarked/"),
    args: c.args.map(arg => arg.startsWith("setfield=prog,") ? arg.slice("setfield=prog,".length) : arg) }]
  : [c]);
for (const c of cases) {
  it(`matches recorded ${c.name}`, async () => {
    const input = Buffer.from(recording.inputs[c.input as keyof typeof recording.inputs], "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: c.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(createHash("sha256").update(output).digest("hex"), c.sha256);
    const tags = stderr.split("\n").filter(line => line.includes(" i:"))
      .map(line => line.split(" i:")[1]!.split(" ")[0]);
    assert.deepEqual(tags, c.expectedTags);
    assert.ok(stderr.includes(`config in time_base: ${c.timebase}, frame_rate: 8/1`), stderr);
    if (c.format === "framecrc") {
      const lines = output.toString().trim().split("\n");
      assert.ok(lines.includes(`#tb 0: ${c.timebase}`));
      assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)), c.expectedPackets);
    } else {
      const bypass = c.field === "prog" && c.op !== "all";
      if (bypass) assert.deepEqual(output, input);
      else for (let n = 0; n < c.frameCount * 2; n++) {
        const field = (n + Number(c.field === "bff")) % 2;
        const line = input.subarray((Math.floor(n / 2) * c.height + field) * c.width,
          (Math.floor(n / 2) * c.height + field + 1) * c.width);
        for (let y = 0; y < c.height; y++) {
          assert.deepEqual(output.subarray((n * c.height + y) * c.width, (n * c.height + y + 1) * c.width), line);
        }
      }
    }
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
