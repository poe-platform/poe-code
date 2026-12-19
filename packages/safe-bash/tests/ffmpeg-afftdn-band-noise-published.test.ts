import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const bandNoise = "-7|-6|-5|-4|-3|-2|-1|0|1|2|3|4|5|6|7";

async function run(options: string) {
  const input = Buffer.alloc(16000);
  for (let i = 0; i < 8000; i++) {
    input.writeInt16LE(((i * 73 % 97) - 48) * 20 + (i % 40 < 20 ? 3200 : -3200), i * 2);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: new AbortController().signal,
      args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", `afftdn=nf=-35${options}`, "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, input.length);
    return output;
  } finally { await fs.destroy(); }
}

it("bundled afftdn accepts both band-noise names without changing the default white profile", async () => {
  // Independent @ffmpeg/core 0.12.10 recordings preserve the control PCM for both aliases.
  const control = await run("");
  for (const option of ["band_noise", "bn"]) {
    assert.deepEqual(await run(`:${option}=${bandNoise}`), control);
  }
});

it("bundled afftdn applies the custom profile with either option name", async () => {
  const white = await run("");
  const custom = await run(`:noise_type=custom:band_noise=${bandNoise}`);
  assert.notDeepEqual(custom, white);
  assert.deepEqual(await run(`:nt=c:bn=${bandNoise}`), custom);
  assert.deepEqual(await run(`:nt=c:bn=${Array(15).fill(7).join("|")}`), white);
});
