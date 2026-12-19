import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";

const inactiveGains = ["fc_in", "sl_in", "sr_in", "bl_in", "br_in", "bc_in", "lfe_in", "bc_out", "sl_out", "sr_out"];

async function render(filter: string) {
  const input = Buffer.alloc(4096 * 4);
  for (let i = 0; i < 4096; i++) {
    input.writeInt16LE((i % 128 < 64 ? 1 : -1) * 900, i * 4);
    input.writeInt16LE(((i + 13) % 128 < 64 ? 1 : -1) * 600, i * 4 + 2);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", filter, "-f", "s16le", "/out"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { result, stderr, pcm: await readFuseFile(fs, "/out") };
  } finally { await fs.destroy(); }
}

it("surround ignores gains for absent speakers without changing default 5.1 PCM", async () => {
  const baseline = await render("surround");
  assert.equal(baseline.result.exitCode, 0, baseline.stderr);
  assert.equal(baseline.pcm.length, 4096 * 6 * 2);
  assert.ok(baseline.pcm.some(byte => byte !== 0));
  for (const option of inactiveGains) {
    const actual = await render(`surround=${option}=0.5`);
    assert.equal(actual.result.exitCode, 0, `${option}: ${actual.stderr}`);
    assert.equal(actual.stderr, "");
    assert.deepEqual(actual.pcm, baseline.pcm, option);
  }
  for (const value of ["0", "10", "min", "max", "default", "1/2"]) {
    const actual = await render(`surround=${inactiveGains.map(option => `${option}=${value}`).join(":")}`);
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.pcm, baseline.pcm, value);
  }
});

for (const option of inactiveGains) {
  it(`surround validates inactive ${option} before writing output`, async () => {
    for (const [value, exitCode] of [["-0.1", 222], ["10.1", 222], ["bad", 234], ["nan", 234]] as const) {
      const actual = await render(`surround=${option}=${value}`);
      assert.equal(actual.result.exitCode, exitCode, `${option}=${value}: ${actual.stderr}`);
      assert.ok(actual.stderr.includes("surround"), actual.stderr);
      assert.equal(new TextDecoder().decode(actual.pcm), "keep");
    }
  });
}
