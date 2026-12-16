import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("ffmpeg discovers portable codecs and filters through the published ffprobe dependency", async () => {
  const volume = Volume.fromJSON({ "/keep": "unchanged" });
  for (const flag of ["-codecs", "-encoders", "-decoders", "-filters"]) {
    const stdout: Uint8Array[] = [];
    const stderr: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: [flag], cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () { yield new Uint8Array(); throw new Error("read stdin"); })(),
      stdout: { async write(bytes) { stdout.push(bytes); } },
      stderr: { async write(bytes) { stderr.push(bytes); } }
    }, volume);
    const output = Buffer.concat(stdout).toString();
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.deepEqual(stderr, []);
    assert.equal(evalSyncFfmpeg([flag]), output);
    const rows = output.split("\n").map(line => line.trim().split(" ").filter(Boolean));
    if (flag === "-filters") {
      assert.deepEqual(rows.find(row => row[0] === "loudnorm"), ["loudnorm", "A->A"]);
      assert.deepEqual(rows.find(row => row[0] === "gblur"), ["gblur", "V->V"]);
    } else if (flag === "-codecs") {
      assert.equal(rows.find(row => row[1] === "hevc")?.[0]?.slice(0, 3), "..V");
    } else {
      assert.equal(rows.some(row => row[1] === "hevc"), false);
      assert.equal(rows.find(row => row[1] === "pcm_s16le")?.[0], "A.....");
    }
    assert.deepEqual(volume.toJSON(), { "/keep": "unchanged" });
  }
});
