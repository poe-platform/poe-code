import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.alloc(769 * 4);
for (let i = 0; i < 769; i++) {
  const amplitude = i < 257 ? 3000 : 18000;
  for (let channel = 0; channel < 2; channel++) {
    input.writeInt16LE(Math.round(amplitude * (channel === 0 ? 1 : 0.4)
      * (Math.sin(i * 0.21) + 0.3 * Math.sin(i * 1.2 + channel * 0.7))), i * 4 + channel * 2);
  }
}

async function run(filter: string, graph = false) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
        "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const bytes = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(bytes.length, input.length);
    return bytes;
  } finally { await fs.destroy(); }
}

test("bundled adynamicequalizer accepts explicit auto=off as its default", async () => {
  const baseline = await run("adynamicequalizer");
  assert.deepEqual(await run("adynamicequalizer=auto=off"), baseline);
  assert.deepEqual(await run("adynamicequalizer=auto=disabled", true), baseline);
});

test("bundled adynamicequalizer learns, freezes, resets and adapts its threshold", async () => {
  // Explicit frames place the runtime transition just before the level change.
  const prefix = "asetnsamples=n=128:p=0,";
  const filter = "adynamicequalizer@eq=mode=cutbelow:auto=on";
  const learning = await run(prefix + filter);
  const frozen = await run(prefix + "asendcmd=c='0.032 adynamicequalizer@eq auto off'," + filter);
  const disabled = await run(prefix + "asendcmd=c='0.032 adynamicequalizer@eq auto disabled'," + filter);
  const boundary = 256 * 4;
  assert.deepEqual(frozen.subarray(0, boundary), learning.subarray(0, boundary));
  assert.deepEqual(disabled.subarray(0, boundary), learning.subarray(0, boundary));
  assert.notDeepEqual(frozen.subarray(boundary), learning.subarray(boundary));
  assert.notDeepEqual(disabled.subarray(boundary), frozen.subarray(boundary));

  const fixed = await run(prefix + "adynamicequalizer=mode=cutbelow:auto=off");
  const adaptive = await run(prefix + "adynamicequalizer=mode=cutbelow:auto=adaptive", true);
  assert.notDeepEqual(adaptive, fixed);
});
