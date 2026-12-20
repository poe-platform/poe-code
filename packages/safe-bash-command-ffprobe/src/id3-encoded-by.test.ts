import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { writeAudioMetadata } from "@poe-code/audio-ast";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/id3-encoded-by.json" with { type: "json" };

async function probe(bytes: Uint8Array, route: "file" | "mp3" | "stdin", selection: string) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.mp3", bytes);
  const args = ["-v", "error", ...(route === "mp3" ? ["-f", "mp3"] : []),
    "-show_entries", selection, "-of", "json", route === "stdin" ? "pipe:0" : "/in.mp3"];
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits: {
    maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 8192, maxCpuMs: 1000
  } }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(stderr).toBe("");
  expect(result.exitCode).toBe(0);
  return JSON.parse(stdout);
}

// Compact inputs and expected tags recorded with FFprobe 5.1.4.
for (const row of fixture.cases) it(`reports ID3v2.${row.version} encoded_by via file, explicit mp3 and stdin`, async () => {
  const bytes = Buffer.from(row.id3Hex + fixture.audioHex, "hex");
  const expected = { format: { tags: row.tags } };
  for (const selection of ["format_tags", "format_tags=encoded_by"]) {
    for (const route of ["file", "mp3", "stdin"] as const) expect(await probe(bytes, route, selection)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(bytes, ["-show_entries", selection, "-of", "json", "/in.mp3"], () => bytes)!)).toEqual(expected);
  }
});

it("keeps encoded_by distinct from encoder, disc, copyright and custom fields", async () => {
  const tags = { encoded_by: "Fields", encoder: "Software", disc: "2/3", copyright: "Owner", custom: "kept" };
  const bytes = writeAudioMetadata(Buffer.from(fixture.audioHex, "hex"), tags);
  expect(await probe(bytes, "file", "format_tags")).toEqual({ format: { tags } });
});
