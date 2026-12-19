import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("keeps explicitly requested G.726 packets and sample duration in MOV", async () => {
  const input = Buffer.alloc(2050);
  for (let i = 0; i < 1025; i++) input.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
      "-c:a", "g726", "-b:a", "32000", "-f", "mov", "/out.mov"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out.mov") as Buffer;
  const entry = output.indexOf("stsd") + 16;
  assert.equal(output.subarray(entry, entry + 4).toString("hex"), "6d730045");
  assert.equal(output.readUInt16BE(entry + 22), 4);
  const mdat = output.indexOf("mdat");
  const payload = output.subarray(mdat + 4, mdat - 4 + output.readUInt32BE(mdat - 4));
  assert.equal(payload.length, 513);
  assert.equal(createHash("sha256").update(payload).digest("hex"),
    "ae30f5f72707cae442c46b58e3b68455577f84d786e5329730e1d61a2e2ad37a");
  const stts = output.indexOf("stts");
  assert.equal(output.readUInt32BE(stts + 8), 1);
  assert.equal(output.readUInt32BE(stts + 12), 1);
  assert.equal(output.readUInt32BE(stts + 16), 1025);
});
