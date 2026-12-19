import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("writes the recorded raw G.726 payload through async and sync FFmpeg", async () => {
  const input = Buffer.alloc(2050);
  for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
  const volume = Volume.fromJSON({ "/in": input });
  const args = ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
    "-c:a", "g726", "-b:a", "32000", "-f", "g726", "/out.g726"];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out.g726") as Buffer;
  assert.equal(output.length, 513);
  assert.equal(output.at(-1), 0x20);
  // Recorded FFmpeg 5.1.4 reference; no native process is needed in tests.
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "ae30f5f72707cae442c46b58e3b68455577f84d786e5329730e1d61a2e2ad37a");
  volume.unlinkSync("/out.g726");
  assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
    (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
  assert.deepEqual(volume.readFileSync("/out.g726"), output);
});

it("lists the G.726 output format", () => {
  assert.match(evalSyncFfmpeg(["-formats"])!, / E g726\s+raw big-endian G\.726/);
});
