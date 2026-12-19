import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe WASM 5.1.4 format tags; the parser tests cover header variants.
it("replaces mixed-case LRC tags with automatic and explicit format selection", async () => {
  const bytes = new TextEncoder().encode(
    "[ar:Kay]\r\n[group:One]\r\n[gROUP:Two]\r\n[00:01.00]Hello\r\n[00:03.00]World\r\n");
  const expected = { format: { tags: { artist: "Kay", gROUP: "Two" } } };
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.lrc", bytes);
    for (const explicit of [false, true]) {
      const args = ["-v", "error", ...(explicit ? ["-f", "lrc"] : []),
        "-show_entries", "format_tags", "-of", "json", "/in.lrc"];
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    }
  } finally { await fs.destroy(); }
});

it("retains input, output and memory bounds for duplicate LRC tags", async () => {
  const bytes = new TextEncoder().encode("[group:One]\n[gROUP:Two]\n[00:01.00]Hello\n");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.lrc", bytes);
    for (const [limit, value] of Object.entries({ maxInputBytes: bytes.length - 1, maxOutputBytes: 1, maxMemoryBytes: 1 })) {
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: { [limit]: value } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_entries", "format_tags", "-of", "json", "/in.lrc"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode).toBe(1);
      expect(diagnostic).toContain(limit);
      expect(output).toBe("");
    }
  } finally { await fs.destroy(); }
});
