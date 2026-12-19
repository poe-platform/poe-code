import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg applies unqualified AAC bitstream filters to every copied packet", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = readFileSync(new URL("../../safe-bash-command-ffmpeg/src/fixtures/adts-framecrc.aac", import.meta.url));
  const command = createFfmpegCommand({ limits: {
    maxInputBytes: 4096, maxOutputBytes: 4096, maxFileBytes: 4096, maxOperations: 10000, timeoutMs: 10000
  } });
  const outputs: string[] = [];
  try {
    await writeFuseFile(fs, "/in.aac", input);
    for (const flag of ["-bsf:a", "-bsf"]) {
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await command.execute({ command: "ffmpeg",
        args: ["-v", "error", "-i", "/in.aac", "-c:a", "copy", flag, "null,aac_adtstoasc,null", "-f", "framecrc", "-"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, `${flag}: ${Buffer.concat(stderr)}`);
      const output = Buffer.concat(stdout).toString();
      outputs.push(output);
      assert.ok(output.includes("#tb 0: 1/28224000\n"), output);
      assert.ok(output.includes("#codec_id 0: aac\n"), output);
      assert.ok(output.includes("#sample_rate 0: 8000\n"), output);
      // Recorded FFmpeg 7.0.2 packet fields; side data is compared with the typed control below.
      assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
        .map(line => line.split(",").slice(0, 6).map(field => field.trim())), [
        ["0", "0", "0", "3612672", "551", "0x9060ee8e"],
        ["0", "3612672", "3612672", "3612672", "531", "0x96d12222"],
        ["0", "7225344", "7225344", "3612672", "529", "0xa2c60e43"],
        ["0", "10838016", "10838016", "3612672", "539", "0xe0b9e71b"],
        ["0", "14450688", "14450688", "3612672", "5", "0x03c001be"]
      ]);
    }
    assert.equal(outputs[1], outputs[0]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.aac")), input);
  } finally {
    await fs.destroy();
  }
});

test("bundled ffmpeg rejects AAC bitstream filters on copied PCM audio", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = encodeWav({ sampleRate: 8000, channels: [new Float64Array(20)] });
  try {
    await writeFuseFile(fs, "/in.wav", input);
    for (const flag of ["-bsf:a", "-bsf"]) {
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({ command: "ffmpeg",
        args: ["-v", "error", "-i", "/in.wav", "-c:a", "copy", flag, "null,aac_adtstoasc,null", "-f", "framecrc", "-"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      const error = Buffer.concat(stderr).toString();
      assert.notEqual(result.exitCode, 0, flag);
      assert.ok(error.includes("aac_adtstoasc") && error.includes("pcm_s16le"), error);
      assert.equal(Buffer.concat(stdout).length, 0);
    }
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
  } finally {
    await fs.destroy();
  }
});
