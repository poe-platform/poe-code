import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Known profiles independently recorded with native FFprobe/PyAV.
// The unknown fixture is Main with profile_idc changed to 31 in hvcC, VPS and SPS.
test("bundled ffprobe preserves HEVC profiles without defaulting unknown profiles to Main", async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createFfprobeCommand();
  try {
    for (const [file, profileIdc, profile] of [
      ["hevc-main8.mp4", 1, "Main"],
      ["hevc-main10.mp4", 2, "Main 10"],
      ["hdr10-all-keyframes.mp4", 4, "Rext"],
      ["hevc-unknown.mp4", 31, "31"]
    ] as const) {
      const bytes = readFileSync(new URL(`./fixtures/hevc-profile/${file}`, import.meta.url));
      const config = bytes.indexOf("hvcC");
      assert.ok(config >= 0, file);
      assert.equal(bytes[config + 5]! & 31, profileIdc, file);
      await writeFuseFile(fs, `/${file}`, bytes);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await command.execute({
        command: "ffprobe", args: ["-v", "error", "-show_streams", "-of", "json", `/${file}`],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const { streams } = JSON.parse(Buffer.concat(stdout).toString());
      assert.equal(streams.length, 1, file);
      assert.equal(streams[0].codec_name, "hevc", file);
      assert.equal(streams[0].profile, profile, file);
    }
  } finally {
    await fs.destroy();
  }
});
