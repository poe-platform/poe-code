import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled surround negotiates stereo to 3.0 with silent center before 7.1 upmix", async () => {
  const frames = 1537;
  const stereo = Buffer.alloc(frames * 2 * 2);
  const explicit = Buffer.alloc(frames * 3 * 2);
  for (let i = 0; i < frames; i++) for (let c = 0; c < 2; c++) {
    const sample = Math.round((i < 768 ? 92 : 135) * Math.sin((0.143 + c * 0.017) * i + c * 0.6)
      + (c === 0 ? 60 : -28) * Math.sin(i * 0.42));
    stereo.writeInt16LE(sample, (i * 2 + c) * 2);
    explicit.writeInt16LE(sample, (i * 3 + c) * 2);
  }
  const outputs: Buffer[] = [];
  for (const mode of ["simple", "graph", "explicit", "omitted"]) {
    const fs = createMemoryFuseFileSystem();
    const input = mode === "explicit" ? explicit : stereo;
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      const filter = `surround=win_size=1024:chl_out=7.1${mode === "omitted" ? "" : ":chl_in=3.0"}`;
      let stderr = "";
      const result = await createFfmpegCommand({ limits: {
        memoryBytes: 64 * 1024 * 1024, timeoutMs: 10000,
        maxInputBytes: input.length, maxOutputBytes: frames * 8 * 2
      } }).execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(15000),
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac",
          ...(mode === "explicit" ? ["3", "-channel_layout", "3.0"] : ["2"]), "-i", "/in",
          ...(mode === "graph" ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
          "-f", "s16le", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, `${mode}: ${stderr}`);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, frames * 8 * 2);
      if (mode !== "omitted") {
        // Recorded FFmpeg 7.0.2: stereo negotiation and explicit [L, R, 0]
        // produce identical PCM in FL, FR, FC, LFE, BL, BR, SL, SR order.
        assert.equal(createHash("sha256").update(output).digest("hex"),
          "fac3d6024b51c979e1a0a7138cd9d6f116abce0be04cd0684d4a2af6f4c2a8d1", mode);
      }
      outputs.push(output);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  }
  let changed = 0;
  for (let offset = 0; offset < outputs[0]!.length; offset += 2) {
    if (outputs[0]!.readInt16LE(offset) !== outputs[3]!.readInt16LE(offset)) changed++;
  }
  // Ignoring chl_in uses the stereo upmixer and changes the native output.
  assert.equal(changed, 2725);
});
