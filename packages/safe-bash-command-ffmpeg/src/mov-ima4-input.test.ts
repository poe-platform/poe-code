import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

const input = readFileSync(new URL("./fixtures/mp4-ast/mov-ima4.mov", import.meta.url));

it("decodes native IMA4 MOV to exact PCM and preserves stream-copy packets", async () => {
  const volume = Volume.fromJSON({ "/out.raw": "keep" });
  volume.writeFileSync("/input.mov", input);
  const run = async (args: string[]) => {
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", ...args], cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
  };
  await run(["-i", "/input.mov", "-c:a", "copy", "/copy.mov"]);
  await run(["-i", "/input.mov", "-c:a", "pcm_s16le", "/out.wav"]);
  assert.deepEqual(parseMp4(volume.readFileSync("/copy.mov") as Buffer).tracks[0]!.samples.map(sample => sample.data),
    parseMp4(input).tracks[0]!.samples.map(sample => sample.data));
  // FFmpeg n9.0.2-39-g7adfbe40dc-20261031 decoded PCM, including the final padded packet.
  for (const source of ["/input.mov", "/copy.mov", "/out.wav"]) {
    await run(["-i", source, "-c:a", "pcm_s16le", "-f", "s16le", "/out.raw"]);
    const output = volume.readFileSync("/out.raw") as Buffer;
    assert.equal(output.length, 33024);
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "921245f6f96baf866c47b70039a91ac1c91e9ac9e71862c5cb65163b4aaab593");
  }
});
