import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

it("honors the ALAC encoder in async and sync MOV output and preserves stream copies", async () => {
  const input = Buffer.alloc(8200 * 4);
  for (let i = 0; i < 8200; i++) {
    input.writeInt16LE(i, i * 4);
    input.writeInt16LE(111, i * 4 + 2);
  }
  const volume = Volume.fromJSON({ "/source.raw": input, "/out.mov": "keep" });
  const args = ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/source.raw", "-c:a", "alac", "/out.mov"];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,

    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  const verify = (path: string) => {
    const output = volume.readFileSync(path) as Buffer;
    // FFmpeg n9.0.2-39-g7adfbe40dc identified ALAC and decoded these MOV bytes
    // losslessly to all 8,200 stereo input frames.
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "599788fc4e46c4c6daba4b0fd405e2fe6074bddf681e96f3b37f2492e523bd7e");
  };
  verify("/out.mov");
  const read = (path: string) => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined;
  const write = (path: string, bytes: Uint8Array) => { volume.writeFileSync(path, bytes); return true; };
  assert.equal(evalSyncFfmpeg([...args.slice(0, -1), "/sync.mov"], undefined, read, write), "");
  verify("/sync.mov");
  assert.equal(evalSyncFfmpeg(["-i", "/out.mov", "-c:a", "copy", "/copy.mov"], undefined, read, write), "");
  verify("/copy.mov");
});
