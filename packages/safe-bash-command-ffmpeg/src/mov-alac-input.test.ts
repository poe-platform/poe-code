import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

const input = readFileSync(new URL("./fixtures/mp4-ast/caf-alac-copy.mov", import.meta.url));

it("decodes native ALAC MOV to exact PCM and preserves stream-copy packets", async () => {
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
  // FFmpeg n9.0.2-39-g7adfbe40dc-20261031 decoded these exact containers
  // to the same PCM verified below, including the final padded packet.
  assert.equal(createHash("sha256").update(volume.readFileSync("/copy.mov") as Buffer).digest("hex"),
    "3c662bbf001ffe55ea1a9fcb77c4652c1681915dba58c282f781d07d57c73e80");
  for (const source of ["/input.mov", "/copy.mov"]) {
    await run(["-i", source, "-c:a", "pcm_s16le", "-f", "s16le", "/out.raw"]);
    const output = volume.readFileSync("/out.raw") as Buffer;
    assert.equal(output.length, 32800);
    assert.equal(output.subarray(0, 12).toString("hex"), "00006f0001006f0002006f00");
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "50d5595b384041baf4e0d17bef38434d327019e750cd522c87b3cf80a6fc41bf");
  }
});
