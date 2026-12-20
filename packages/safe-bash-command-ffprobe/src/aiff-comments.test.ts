import { expect, it } from "vitest";
import { probeAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 5.1.4 results: COMT is ignored; ANNO supplies comment.
// Pipes stop at SSND, so metadata after the sound is not reported.
const single = Buffer.from("434f4d54000000100001d693a40000000005466972737400", "hex");
const multiple = Buffer.from("434f4d540000001c0002d693a40000000005466972737400d693a400000000044e657874", "hex");
const anno = Buffer.from("414e4e4f000000044e6f7465", "hex");
const cases = [
  { name: "single COMT", chunks: [single], comment: undefined, sdkComment: "First" },
  { name: "multiple COMT records", chunks: [multiple], comment: undefined, sdkComment: "First\nNext" },
  { name: "ANNO before COMT", chunks: [anno, multiple], comment: "Note", sdkComment: "Note\nFirst\nNext" },
  { name: "ANNO after COMT", chunks: [multiple, anno], comment: "Note", sdkComment: "Note" }
].flatMap(test => ["before", "after"].map(position => {
  const comm = Buffer.from("434f4d4d000000120001000000640010400bfa00000000000000", "hex");
  const sound = Buffer.alloc(216);
  sound.write("SSND");
  sound.writeUInt32BE(208, 4);
  const bytes = Buffer.concat([Buffer.from("FORM\0\0\0\0AIFF"), comm,
    ...(position === "before" ? [...test.chunks, sound] : [sound, ...test.chunks])]);
  bytes.writeUInt32BE(bytes.length - 8, 4);
  return { ...test, position, bytes };
}));
const args = ["-v", "error", "-show_entries", "format_tags", "-of", "json"];

for (const route of ["automatic", "explicit", "stdin"]) {
  it.each(cases)(`ignores $name $position SSND via ${route}`, async ({ bytes, comment, position }) => {
    const fs = createMemoryFuseFileSystem();
    if (route !== "stdin") await writeFuseFile(fs, "/in.aiff", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: bytes.length, maxMemoryBytes: 8 * 1024 * 1024, maxOutputBytes: 8192
    } }).execute({
      command: "ffprobe", ...createCommandArguments([...args,
        ...(route === "explicit" ? ["-f", "aiff"] : []), route === "stdin" ? "pipe:0" : "/in.aiff"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { if (route === "stdin") yield bytes; } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(JSON.parse(output)).toEqual({ format: comment === undefined || route === "stdin" && position === "after"
      ? {} : { tags: { comment } } });
  });
}

it.each(cases.filter(test => test.position === "before"))("retains $name in the audio SDK", ({ bytes, sdkComment }) => {
  expect(probeAudio(bytes).tags).toEqual({ comment: sdkComment });
});

it("ignores COMT in the synchronous command", () => {
  const { bytes } = cases.find(test => test.name === "ANNO before COMT" && test.position === "before")!;
  const output = evalSyncFfprobe(bytes, [...args, "/in.aiff"], () => bytes);
  expect(output).toBeDefined();
  expect(JSON.parse(output!)).toEqual({ format: { tags: { comment: "Note" } } });
});
