import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// FFprobe WASM (@ffmpeg/core 0.12.10): original names are grouped before alias conversion.
const cases = [
  ["TRACKNUMBER-first", { track: "02" }],
  ["TRACKNUMBER-last", { track: "01" }],
  ["TRACKNUMBER-duplicate", { track: "01;02" }],
  ["DISCNUMBER-first", { disc: "02" }],
  ["ALBUMARTIST-first", { album_artist: "02" }],
  ["DESCRIPTION-first", { comment: "02" }]
] as const;
for (const [name, tags] of cases) for (const route of ["file", "stdin", "sync"] as const) for (const explicit of [false, true]) {
  it(`resolves ${name} via ${route} with ${explicit ? "explicit" : "detected"} FLAC`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/flac-alias-collisions/${name}.flac`, import.meta.url));
    const args = ["-v", "error", "-show_entries", "format_tags", "-of", "json", ...explicit ? ["-f", "flac"] : [], route === "stdin" ? "-" : "/in.flac"];
    let output = "", diagnostic = "";
    if (route === "sync") output = evalSyncFfprobe(undefined, args, () => bytes) ?? "";
    else {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.flac", bytes);
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13); } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
    }
    expect(JSON.parse(output)).toEqual({ format: { tags } });
  });
}
