import assert from "node:assert/strict";
import { it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFmpeg/FFprobe 7.0.2 help lookup results (stdout, empty stderr, status 0).
it("reports the requested unknown bitstream filter through each help alias", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const flag of ["-h", "-?", "-help", "--help"]) {
      for (const name of ["absent_local", "missing_test"]) {
        const args = ["-hide_banner", flag, `bsf=${name}`];
        const expected = `Unknown bit stream filter '${name}'.\n`;
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args, fs, cwd: "/", env: {},
          signal: new AbortController().signal,
          stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal(stdout, expected);
        assert.equal(evalSyncFfprobe(undefined, args), expected);
      }
    }
  } finally { await fs.destroy(); }
});

it("checks the UTF-8 diagnostic budget before writing", async () => {
  const fs = createMemoryFuseFileSystem();
  const args = ["-h", "bsf=absent_é"];
  const expected = "Unknown bit stream filter 'absent_é'.\n";
  const size = new TextEncoder().encode(expected).byteLength;
  try {
    for (const maxOutputBytes of [size - 1, size]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
        command: "ffprobe", args, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, maxOutputBytes < size ? 1 : 0, stderr);
      assert.equal(stdout, maxOutputBytes < size ? "" : expected);
      if (maxOutputBytes < size) assert.ok(stderr.includes("maxOutputBytes"), stderr);
      else assert.equal(stderr, "");
    }
  } finally { await fs.destroy(); }
});
