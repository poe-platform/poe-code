import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createSoxCommand } from "../src/commands/sox/index.js";

// PCM16 stereo at 8000 Hz: frame j is [100*j+1, 100*j+2].
const input = Buffer.alloc(44 + 65 * 4);
input.write("RIFF");
input.writeUInt32LE(input.length - 8, 4);
input.write("WAVEfmt ", 8);
input.writeUInt32LE(16, 16);
input.writeUInt16LE(1, 20);
input.writeUInt16LE(2, 22);
input.writeUInt32LE(8000, 24);
input.writeUInt32LE(32000, 28);
input.writeUInt16LE(4, 32);
input.writeUInt16LE(16, 34);
input.write("data", 36);
input.writeUInt32LE(65 * 4, 40);
for (let frame = 0; frame < 65; frame++) {
  input.writeInt16LE(100 * frame + 1, 44 + frame * 4);
  input.writeInt16LE(100 * frame + 2, 46 + frame * 4);
}

async function run(trim: string[], maxOutputBytes = 1024) {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createSoxCommand({ limits: { maxOutputBytes } }).execute({
      command: "sox", args: ["-D", "-t", "wav", "-", "-t", "raw", "-L", "-e",
        "signed-integer", "-b", "16", "-r", "4000", "-", "rate", "-q", "4000", ...trim],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(5000),
      stdin: (async function* () { yield input; })(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

// SoX 14.4.2 recordings: rate drains 33 frames, but the declared signal
// length is 65 interleaved samples, so end-relative trim uses frame 32.
for (const { trim, start, frames } of [
  { trim: [], start: 0, frames: 33 },
  { trim: ["trim", "0", "-1s"], start: 0, frames: 31 },
  { trim: ["trim", "-2s"], start: 30, frames: 3 },
  { trim: ["trim", "0", "=30s"], start: 0, frames: 30 }
]) {
  test(`bundled SoX preserves declared end and real EOF: ${trim.join(" ") || "untrimmed"}`, async () => {
    const result = await run(trim);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const expected = Buffer.alloc(frames * 4);
    for (let frame = 0; frame < frames; frame++) {
      expected.writeInt16LE(200 * (start + frame) + 1, frame * 4);
      expected.writeInt16LE(200 * (start + frame) + 2, frame * 4 + 2);
    }
    assert.deepEqual(result.stdout, expected);
  });
}

test("bundled SoX budgets all three frames in an open-ended trim", async () => {
  const result = await run(["trim", "-2s"], 8);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /output limit/i);
  assert.equal(result.stdout.length, 0);
});
