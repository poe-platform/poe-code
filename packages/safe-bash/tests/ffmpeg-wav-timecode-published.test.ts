import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded with @ffmpeg/core 0.12.10: RIFF ISMP retains its leading zeros
// as timecode in both FFprobe JSON and FFmpeg FFmetadata output.
const wav = Buffer.from("UklGRoQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAATElTVBgAAABJTkZPSVNNUAwAAAAwMDowMTowMjowMwBkYXRhQAAAAAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=", "base64");

for (const command of ["ffprobe", "ffmpeg"] as const) {
  for (const forced of [false, true]) {
    for (const stdin of [false, true]) {
      it(`bundled ${command} normalizes WAV ISMP, forced=${forced}, stdin=${stdin}`, async () => {
        const fs = createMemoryFuseFileSystem();
        let stdout = "", stderr = "";
        try {
          await writeFuseFile(fs, "/a.wav", wav);
          const input = stdin ? "-" : "/a.wav";
          const result = await (command === "ffprobe" ? createFfprobeCommand() : createFfmpegCommand()).execute({
            command, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            args: ["-v", "error", ...(forced ? ["-f", "wav"] : []),
              ...(command === "ffprobe" ? ["-show_entries", "format_tags", "-of", "json", input]
                : ["-i", input, "-f", "ffmetadata", "-"])],
            stdin: (async function* () {
              if (stdin) for (let offset = 0; offset < wav.length; offset += 13) yield wav.subarray(offset, offset + 13);
            })(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          if (command === "ffprobe") assert.deepEqual(JSON.parse(stdout).format.tags, { timecode: "00:01:02:03" });
          else {
            const [header, ...lines] = stdout.trim().split("\n");
            assert.equal(header, ";FFMETADATA1");
            const { encoder, ...tags } = Object.fromEntries(lines.map(line => line.split("=")));
            assert.ok(encoder?.startsWith("Lavf"));
            assert.deepEqual(tags, { timecode: "00:01:02:03" });
          }
        } finally { await fs.destroy(); }
      });
    }
  }
}

for (const stdin of [false, true]) {
  for (const maxInputBytes of [undefined, 1]) {
    it(`bundled WAV timecode keeps unknown tags and input limits, stdin=${stdin}, limit=${maxInputBytes}`, async () => {
      const unknown = Buffer.from("ZZZZ\x08\x00\x00\x00unknown\x00", "binary");
      const bytes = Buffer.concat([wav.subarray(0, 68), unknown, wav.subarray(68)]);
      bytes.writeUInt32LE(bytes.length - 8, 4);
      bytes.writeUInt32LE(24 + unknown.length, 40);
      const fs = createMemoryFuseFileSystem();
      let stdout = "", stderr = "";
      try {
        await writeFuseFile(fs, "/a.wav", bytes);
        const result = await createFfprobeCommand(maxInputBytes === undefined ? {} : { limits: { maxInputBytes } }).execute({
          command: "ffprobe", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-show_entries", "format_tags", "-of", "json", stdin ? "-" : "/a.wav"],
          stdin: (async function* () {
            if (stdin) for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          })(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        if (maxInputBytes === undefined) {
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.deepEqual(JSON.parse(stdout).format.tags, { timecode: "00:01:02:03", ZZZZ: "unknown" });
        } else {
          assert.notEqual(result.exitCode, 0);
          assert.ok(stderr.includes("Media input limit exceeded"), stderr);
        }
      } finally { await fs.destroy(); }
    });
  }
}
