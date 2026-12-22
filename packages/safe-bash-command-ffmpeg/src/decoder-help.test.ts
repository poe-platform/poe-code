import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Headers recorded from FFmpeg 7.0.2; native buffer and threading flags do
// not describe the portable decoder, which reports its own capabilities.
const headers = [
  ["pcm_s16le", "Decoder pcm_s16le [PCM signed 16-bit little-endian]:"],
  ["pcm_u8", "Decoder pcm_u8 [PCM unsigned 8-bit]:"]
];

it("describes advertised decoders through every help alias and execution path", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, header] of headers) {
      for (const flag of ["-h", "-?", "-help", "--help"]) {
        const args = ["-hide_banner", flag, `decoder=${name}`];
        let stdout = "", stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args, fs, cwd: "/", env: {},
          signal: new AbortController().signal,
          stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal(stdout, `${header}\n    General capabilities: none\n    Threading capabilities: none\n`);
        assert.equal(evalSyncFfmpeg(args), stdout);
      }
    }
  } finally { await fs.destroy(); }
});

it("checks the complete decoder help byte length before writing", async () => {
  const fs = createMemoryFuseFileSystem();
  const args = ["-h", "decoder=pcm_s16le"];
  const expected = "Decoder pcm_s16le [PCM signed 16-bit little-endian]:\n    General capabilities: none\n    Threading capabilities: none\n";
  try {
    for (const maxOutputBytes of [1, expected.length - 1, expected.length]) {
      let stdout = "", stderr = "";
      const result = await createFfmpegCommand({ limits: { maxOutputBytes } }).execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, maxOutputBytes < expected.length ? 1 : 0, stderr);
      assert.equal(stdout, maxOutputBytes < expected.length ? "" : expected);
      if (maxOutputBytes < expected.length) assert.ok(stderr.includes("maxOutputBytes"), stderr);
      else assert.equal(stderr, "");
    }
  } finally { await fs.destroy(); }
});
