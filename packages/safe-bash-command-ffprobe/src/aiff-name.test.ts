import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 5.1.4 results for NAME before/after SSND and after an APPL chunk.
// The AIFF contains 100 mono PCM16 samples at 8000 Hz.
const cases = [
  { text: "Title", title: "Title" },
  { text: "\0", title: "" },
  { text: undefined, title: undefined },
  { text: " Text  ", title: " Text  " },
  { text: "A\0B", title: "A" },
  { text: " Text  \0B", title: " Text  " }
].flatMap(({ text, title }) => ["before SSND", "after SSND", "after APPL"].map(position => {
  const comm = Buffer.from("434f4d4d000000120001000000640010400bfa00000000000000", "hex");
  const sound = Buffer.alloc(216);
  sound.write("SSND");
  sound.writeUInt32BE(208, 4);
  const name = Buffer.alloc(text === undefined ? 0 : 8 + text.length + text.length % 2);
  if (text !== undefined) {
    name.write("NAME");
    name.writeUInt32BE(text.length, 4);
    name.write(text, 8);
    // Deliberately nonzero alignment padding is outside NAME's declared payload.
    if (text.length % 2) name[name.length - 1] = 88;
  }
  const chunks = position === "before SSND" ? [comm, name, sound]
    : position === "after SSND" ? [comm, sound, name]
      : [comm, sound, Buffer.from("4150504c0000000454455354", "hex"), name];
  const bytes = Buffer.concat([Buffer.from("FORM\0\0\0\0AIFF"), ...chunks]);
  bytes.writeUInt32BE(bytes.length - 8, 4);
  return { text, title, position, bytes };
}));
const args = ["-v", "error", "-show_entries", "format_tags", "-of", "json"];

it.each(cases)("preserves NAME $text $position with automatic and explicit detection", async ({ bytes, title }) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.aiff", bytes);
  for (const format of [[], ["-f", "aiff"]]) {
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments([...args, ...format, "/in.aiff"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(JSON.parse(output).format.tags ?? {}).toEqual(title === undefined ? {} : { title });
  }
});

it("preserves AIFF NAME spaces through the synchronous command", () => {
  const { bytes, title } = cases.find(test => test.text === " Text  " && test.position === "after APPL")!;
  const output = evalSyncFfprobe(bytes, [...args, "/in.aiff"], () => bytes);
  expect(output).toBeDefined();
  expect(JSON.parse(output!)).toEqual({ format: { tags: { title } } });
});
