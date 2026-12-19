import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe WASM 5.1.4 format tags; the parser owns the header matrix.
it("reports LRC encoder and encoder_version with automatic and explicit format selection", async () => {
  const bytes = new TextEncoder().encode("[ar:Kay]\r\n[re:Studio]\r\n[ve:1.2]\r\n[00:01.00]Hello\r\n[00:03.00]World\r\n");
  const expected = { format: { tags: { artist: "Kay", encoder: "Studio", encoder_version: "1.2" } } };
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
    expect(await readFuseFile(fs, "/in.lrc")).toEqual(bytes);
  } finally { await fs.destroy(); }
});
